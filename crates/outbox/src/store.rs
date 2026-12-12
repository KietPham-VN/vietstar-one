use chrono::{DateTime, Utc};
use serde_json::Value;
use sqlx::{PgConnection, PgPool, Postgres, Transaction};
use uuid::Uuid;
use vietstar_application::PendingEvent;

/// Append an event using the command's existing transaction.
///
/// The caller owns the surrounding transaction and commits all aggregate writes,
/// audits and events together. Issue all events for each committed aggregate version
/// before advancing that aggregate to the next version.
pub async fn enqueue(
    transaction: &mut Transaction<'_, Postgres>,
    event: &PendingEvent,
) -> Result<(), sqlx::Error> {
    let metadata = &event.metadata;
    sqlx::query(
        "INSERT INTO outbox_events (
            event_id, aggregate_id, aggregate_type, aggregate_version, event_type,
            schema_version, payload, correlation_id, causation_id, created_at
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)",
    )
    .bind(metadata.event_id.as_uuid())
    .bind(metadata.aggregate_id.as_uuid())
    .bind(&metadata.aggregate_type)
    .bind(metadata.aggregate_version.get())
    .bind(&metadata.event_type)
    .bind(i32::from(metadata.schema_version.get()))
    .bind(&event.payload)
    .bind(metadata.correlation_id.as_uuid())
    .bind(metadata.causation_id.as_ref().map(|id| id.as_uuid()))
    .bind(metadata.created_at)
    .execute(transaction.as_mut())
    .await?;
    Ok(())
}

#[derive(Debug, sqlx::FromRow)]
pub struct ClaimedEvent {
    pub event_id: Uuid,
    pub aggregate_id: Uuid,
    pub aggregate_type: String,
    pub aggregate_version: i64,
    pub event_type: String,
    pub schema_version: i32,
    pub payload: Value,
    pub correlation_id: Uuid,
    pub causation_id: Option<Uuid>,
    pub created_at: DateTime<Utc>,
    pub attempt_count: i32,
    pub(crate) lease_owner: Uuid,
    pub(crate) lease_token: Uuid,
}

#[derive(Debug, Default, PartialEq, Eq, sqlx::FromRow)]
pub struct QueueStatus {
    pub pending: i64,
    pub processing: i64,
    pub completed: i64,
    pub dead: i64,
}

/// Inspect counts without reading any event payloads or altering the queue.
pub async fn queue_status(pool: &PgPool) -> Result<QueueStatus, sqlx::Error> {
    sqlx::query_as(
        "SELECT count(*) FILTER (WHERE state = 'pending') AS pending,
                count(*) FILTER (WHERE state = 'processing') AS processing,
                count(*) FILTER (WHERE state = 'completed') AS completed,
                count(*) FILTER (WHERE state = 'dead') AS dead
         FROM outbox_events",
    )
    .fetch_one(pool)
    .await
}

/// Dead-letter diagnostics without payloads, which may contain business data.
#[derive(Debug, PartialEq, Eq, sqlx::FromRow)]
pub struct DeadLetter {
    pub event_id: Uuid,
    pub aggregate_type: String,
    pub aggregate_id: Uuid,
    pub aggregate_version: i64,
    pub event_type: String,
    pub schema_version: i32,
    pub attempt_count: i32,
    pub last_failure: String,
    pub processed_at: DateTime<Utc>,
}

pub const MAX_DEAD_LETTER_PAGE: u32 = 500;

/// List the oldest dead events first. Each one blocks its aggregate's later routed events.
pub async fn dead_letters(pool: &PgPool, limit: u32) -> Result<Vec<DeadLetter>, sqlx::Error> {
    let limit = i64::from(limit.clamp(1, MAX_DEAD_LETTER_PAGE));
    sqlx::query_as(
        "SELECT event_id, aggregate_type, aggregate_id, aggregate_version, event_type,
                schema_version, attempt_count, last_failure, processed_at
         FROM outbox_events WHERE state = 'dead'
         ORDER BY processed_at, event_id
         LIMIT $1",
    )
    .bind(limit)
    .fetch_all(pool)
    .await
}

/// Return one dead event to the queue with a fresh attempt budget. Subscribers
/// whose inbox receipt already exists are skipped on the next delivery.
/// Returns false when the event does not exist or is not dead.
pub async fn replay_dead(pool: &PgPool, event_id: Uuid) -> Result<bool, sqlx::Error> {
    let result = sqlx::query(
        "UPDATE outbox_events
         SET state = 'pending', attempt_count = 0, next_attempt_at = clock_timestamp(),
             processed_at = NULL
         WHERE event_id = $1 AND state = 'dead'",
    )
    .bind(event_id)
    .execute(pool)
    .await?;
    Ok(result.rows_affected() == 1)
}

#[derive(Default)]
pub(crate) struct Routes {
    pub event_types: Vec<String>,
    pub schema_versions: Vec<i32>,
    pub consumers: Vec<String>,
}

#[derive(sqlx::FromRow)]
pub(crate) struct Reconciled {
    pub completed: i64,
    pub dead: i64,
}

pub(crate) async fn reap_exhausted(
    pool: &PgPool,
    routes: &Routes,
    limit: i64,
    attempt_limit: i32,
) -> Result<Reconciled, sqlx::Error> {
    let mut transaction = pool.begin().await?;
    let exhausted: Vec<Uuid> = sqlx::query_scalar(
        "SELECT event_id FROM outbox_events e
         WHERE (
             (e.state = 'processing' AND e.lease_expires_at <= statement_timestamp())
             OR (e.state = 'pending' AND e.next_attempt_at <= statement_timestamp())
         ) AND e.attempt_count >= $4
           AND EXISTS (
              SELECT 1 FROM unnest($1::text[], $2::integer[]) AS route(event_type, schema_version)
              WHERE route.event_type = e.event_type AND route.schema_version = e.schema_version
           )
         ORDER BY e.next_attempt_at, e.event_id
         LIMIT $3
         FOR NO KEY UPDATE OF e SKIP LOCKED",
    )
    .bind(&routes.event_types)
    .bind(&routes.schema_versions)
    .bind(limit)
    .bind(attempt_limit)
    .fetch_all(&mut *transaction)
    .await?;
    if exhausted.is_empty() {
        transaction.commit().await?;
        return Ok(Reconciled {
            completed: 0,
            dead: 0,
        });
    }

    // Take a fresh snapshot after locking the events, so a final subscriber
    // commit just before lease expiry is visible even if its worker lost the ACK.
    let result = sqlx::query_as(
        "WITH resolution AS (
            SELECT e.event_id, NOT EXISTS (
                SELECT 1 FROM unnest($2::text[], $3::integer[], $4::text[])
                  AS route(event_type, schema_version, consumer_name)
                WHERE route.event_type = e.event_type AND route.schema_version = e.schema_version
                  AND NOT EXISTS (
                    SELECT 1 FROM consumer_inbox i
                    WHERE i.event_id = e.event_id AND i.consumer_name = route.consumer_name
                  )
            ) AS complete
            FROM outbox_events e WHERE e.event_id = ANY($1::uuid[])
         ), reconciled AS (
            UPDATE outbox_events e
            SET state = CASE WHEN resolution.complete THEN 'completed' ELSE 'dead' END,
                processed_at = clock_timestamp(),
                last_failure = CASE
                    WHEN resolution.complete THEN NULL
                    WHEN e.state = 'processing' THEN 'lease_expired'
                    ELSE COALESCE(e.last_failure, 'lease_expired')
                END,
                lease_owner = NULL, lease_token = NULL, lease_expires_at = NULL
            FROM resolution WHERE e.event_id = resolution.event_id
            RETURNING e.state
         )
         SELECT count(*) FILTER (WHERE state = 'completed') AS completed,
                count(*) FILTER (WHERE state = 'dead') AS dead
         FROM reconciled",
    )
    .bind(exhausted)
    .bind(&routes.event_types)
    .bind(&routes.schema_versions)
    .bind(&routes.consumers)
    .fetch_one(&mut *transaction)
    .await?;
    transaction.commit().await?;
    Ok(result)
}

pub(crate) async fn claim(
    pool: &PgPool,
    routes: &Routes,
    worker_id: Uuid,
    limit: i64,
    attempt_limit: i32,
    lease_ms: i64,
) -> Result<Vec<ClaimedEvent>, sqlx::Error> {
    sqlx::query_as(
        "WITH candidates AS (
            SELECT e.event_id
            FROM outbox_events e
            WHERE (
                (e.state = 'pending' AND e.next_attempt_at <= statement_timestamp())
                OR (e.state = 'processing' AND e.lease_expires_at <= statement_timestamp())
            ) AND e.attempt_count < $4
              AND EXISTS (
                 SELECT 1 FROM unnest($1::text[], $2::integer[]) AS route(event_type, schema_version)
                 WHERE route.event_type = e.event_type AND route.schema_version = e.schema_version
              )
              -- Order only against routed predecessors. An event type without a
              -- registered subscriber stays pending and must not stall its aggregate.
              AND NOT EXISTS (
                 SELECT 1 FROM outbox_events older
                 WHERE older.aggregate_type = e.aggregate_type
                   AND older.aggregate_id = e.aggregate_id AND older.state <> 'completed'
                   AND (older.aggregate_version, older.event_id) < (e.aggregate_version, e.event_id)
                   AND EXISTS (
                      SELECT 1 FROM unnest($1::text[], $2::integer[]) AS route(event_type, schema_version)
                      WHERE route.event_type = older.event_type
                        AND route.schema_version = older.schema_version
                   )
              )
            ORDER BY e.next_attempt_at, e.event_id
            LIMIT $3
            FOR NO KEY UPDATE OF e SKIP LOCKED
         )
         UPDATE outbox_events e
         SET state = 'processing', attempt_count = e.attempt_count + 1, lease_owner = $5,
             lease_token = $6, lease_expires_at = clock_timestamp() + $7::bigint * INTERVAL '1 millisecond'
         FROM candidates
         WHERE e.event_id = candidates.event_id
         RETURNING e.event_id, e.aggregate_id, e.aggregate_type, e.aggregate_version, e.event_type,
                   e.schema_version, e.payload, e.correlation_id, e.causation_id, e.created_at,
                   e.attempt_count, e.lease_owner, e.lease_token",
    )
    .bind(&routes.event_types)
    .bind(&routes.schema_versions)
    .bind(limit)
    .bind(attempt_limit)
    .bind(worker_id)
    .bind(Uuid::now_v7())
    .bind(lease_ms)
    .fetch_all(pool)
    .await
}

/// Returns the delivery transaction's ID when this subscriber still has to run.
pub(crate) async fn begin_delivery(
    connection: &mut PgConnection,
    event: &ClaimedEvent,
    consumer: &str,
) -> Result<Option<String>, sqlx::Error> {
    sqlx::query_scalar(
        "INSERT INTO consumer_inbox (event_id, consumer_name)
         SELECT event_id, $4 FROM outbox_events
         WHERE event_id = $1 AND state = 'processing' AND lease_owner = $2 AND lease_token = $3
           AND lease_expires_at > clock_timestamp()
         ON CONFLICT (consumer_name, event_id) DO NOTHING
         RETURNING pg_current_xact_id()::text",
    )
    .bind(event.event_id)
    .bind(event.lease_owner)
    .bind(event.lease_token)
    .bind(consumer)
    .fetch_optional(connection)
    .await
}

/// Detects a consumer that ended the delivery transaction itself, which would
/// commit effects outside the lease fence.
pub(crate) async fn same_transaction(
    connection: &mut PgConnection,
    transaction_id: &str,
) -> Result<bool, sqlx::Error> {
    let current: Option<String> =
        sqlx::query_scalar("SELECT pg_current_xact_id_if_assigned()::text")
            .fetch_one(connection)
            .await?;
    Ok(current.as_deref() == Some(transaction_id))
}

/// Fence at commit time, holding the outbox lock only for the final check and commit.
pub(crate) async fn fence_delivery(
    connection: &mut PgConnection,
    event: &ClaimedEvent,
) -> Result<bool, sqlx::Error> {
    let current: Option<Uuid> = sqlx::query_scalar(
        "SELECT event_id FROM outbox_events
         WHERE event_id = $1 AND state = 'processing' AND lease_owner = $2 AND lease_token = $3
           AND lease_expires_at > clock_timestamp()
         FOR NO KEY UPDATE",
    )
    .bind(event.event_id)
    .bind(event.lease_owner)
    .bind(event.lease_token)
    .fetch_optional(connection)
    .await?;
    Ok(current.is_some())
}

pub(crate) async fn finish(
    pool: &PgPool,
    event: &ClaimedEvent,
    state: &str,
    failure: Option<&str>,
    retry_delay_ms: i64,
) -> Result<bool, sqlx::Error> {
    let result = sqlx::query(
        "UPDATE outbox_events
         SET state = $4, last_failure = $5,
             processed_at = CASE WHEN $4 IN ('completed', 'dead') THEN clock_timestamp() END,
             next_attempt_at = CASE WHEN $4 = 'pending'
                 THEN clock_timestamp() + $6::bigint * INTERVAL '1 millisecond' ELSE next_attempt_at END,
             lease_owner = NULL, lease_token = NULL, lease_expires_at = NULL
         WHERE event_id = $1 AND state = 'processing' AND lease_owner = $2 AND lease_token = $3
           AND lease_expires_at > clock_timestamp()",
    )
    .bind(event.event_id)
    .bind(event.lease_owner)
    .bind(event.lease_token)
    .bind(state)
    .bind(failure)
    .bind(retry_delay_ms)
    .execute(pool)
    .await?;
    Ok(result.rows_affected() == 1)
}
