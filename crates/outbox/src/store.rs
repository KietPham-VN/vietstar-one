use chrono::{DateTime, Utc};
use serde_json::Value;
use sqlx::{PgConnection, PgPool, Postgres, Transaction};
use std::time::Duration;
use uuid::Uuid;
use vietstar_application::PendingEvent;
use vietstar_database::{AuditRecord, append_audit};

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
    pub skipped: i64,
}

/// Inspect counts without reading any event payloads or altering the queue.
pub async fn queue_status(pool: &PgPool) -> Result<QueueStatus, sqlx::Error> {
    sqlx::query_as(
        "SELECT count(*) FILTER (WHERE state = 'pending') AS pending,
                count(*) FILTER (WHERE state = 'processing') AS processing,
                count(*) FILTER (WHERE state = 'completed') AS completed,
                count(*) FILTER (WHERE state = 'dead') AS dead,
                count(*) FILTER (WHERE state = 'skipped') AS skipped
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
    pub replay_count: i32,
    pub last_failure: String,
    pub processed_at: DateTime<Utc>,
}

pub const MAX_DEAD_LETTER_PAGE: u32 = 500;

/// List the oldest dead events first. Each one blocks its aggregate's later routed events.
pub async fn dead_letters(pool: &PgPool, limit: u32) -> Result<Vec<DeadLetter>, sqlx::Error> {
    let limit = i64::from(limit.clamp(1, MAX_DEAD_LETTER_PAGE));
    sqlx::query_as(
        "SELECT event_id, aggregate_type, aggregate_id, aggregate_version, event_type,
                schema_version, attempt_count, replay_count, last_failure, processed_at
         FROM outbox_events WHERE state = 'dead'
         ORDER BY processed_at, event_id
         LIMIT $1",
    )
    .bind(limit)
    .fetch_all(pool)
    .await
}

/// Why an operator recovery command was refused.
#[derive(Debug, thiserror::Error)]
pub enum RecoveryError {
    #[error("a reason of 1 to 500 characters is required")]
    Reason,
    #[error("no dead event has that ID")]
    NotDead,
    #[error("outbox database failure")]
    Database(#[from] sqlx::Error),
}

/// Return one dead event to the queue with a fresh attempt budget. Subscribers
/// whose inbox receipt already exists are skipped on the next delivery, so a
/// replay never runs a subscriber that already committed. The replay and its
/// reason are audited in the same transaction.
pub async fn replay_dead(pool: &PgPool, event_id: Uuid, reason: &str) -> Result<(), RecoveryError> {
    recover(
        pool,
        event_id,
        reason,
        "UPDATE outbox_events
         SET state = 'pending', attempt_count = 0, next_attempt_at = clock_timestamp(),
             processed_at = NULL, replay_count = replay_count + 1, recovery_reason = $2
         WHERE event_id = $1 AND state = 'dead'",
        "outbox.event.replayed",
    )
    .await
}

/// Give up on one dead event: it becomes `skipped` and stops blocking its
/// aggregate's later events. Subscribers that have not processed it never will;
/// this deliberately breaks their ordering for this one event, so it needs a
/// reason and is audited in the same transaction.
pub async fn skip_dead(pool: &PgPool, event_id: Uuid, reason: &str) -> Result<(), RecoveryError> {
    recover(
        pool,
        event_id,
        reason,
        "UPDATE outbox_events
         SET state = 'skipped', processed_at = clock_timestamp(), recovery_reason = $2
         WHERE event_id = $1 AND state = 'dead'",
        "outbox.event.skipped",
    )
    .await
}

async fn recover(
    pool: &PgPool,
    event_id: Uuid,
    reason: &str,
    statement: &'static str,
    action: &'static str,
) -> Result<(), RecoveryError> {
    let reason = reason.trim();
    if !(1..=500).contains(&reason.chars().count()) {
        return Err(RecoveryError::Reason);
    }
    let mut transaction = pool.begin().await?;
    let updated = sqlx::query(statement)
        .bind(event_id)
        .bind(reason)
        .execute(&mut *transaction)
        .await?;
    if updated.rows_affected() != 1 {
        transaction.rollback().await?;
        return Err(RecoveryError::NotDead);
    }
    operator_audit(&mut transaction, action, "outbox_event", event_id).await?;
    transaction.commit().await?;
    Ok(())
}

/// Operator commands run from the CLI with database credentials and no
/// application principal, so the audit record has no actor.
async fn operator_audit(
    transaction: &mut Transaction<'_, Postgres>,
    action: &str,
    resource_type: &str,
    resource_id: Uuid,
) -> Result<(), sqlx::Error> {
    let request = Uuid::now_v7();
    append_audit(
        transaction,
        &AuditRecord {
            id: Uuid::now_v7(),
            request_id: request,
            correlation_id: request,
            causation_id: None,
            actor_id: None,
            action,
            resource_type,
            resource_id,
            occurred_at: Utc::now(),
        },
    )
    .await
}

/// A worker's subscriptions, in delivery order, and the same routes sorted,
/// which is how the shared registry stores them.
#[derive(Default)]
pub(crate) struct Routes {
    pub event_types: Vec<String>,
    pub schema_versions: Vec<i32>,
    pub consumers: Vec<String>,
    pub registry: Registry,
}

#[derive(Default, Debug, Clone, PartialEq, Eq)]
pub struct Registry {
    pub consumers: Vec<String>,
    pub event_types: Vec<String>,
    pub schema_versions: Vec<i32>,
}

impl Routes {
    pub(crate) fn seal(&mut self) {
        let mut sorted: Vec<_> = self
            .consumers
            .iter()
            .zip(&self.event_types)
            .zip(&self.schema_versions)
            .map(|((consumer, event), version)| (consumer.clone(), event.clone(), *version))
            .collect();
        sorted.sort();
        self.registry = Registry {
            consumers: sorted.iter().map(|route| route.0.clone()).collect(),
            event_types: sorted.iter().map(|route| route.1.clone()).collect(),
            schema_versions: sorted.iter().map(|route| route.2).collect(),
        };
    }
}

/// How this worker's registry relates to the shared one.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Registration {
    /// No registry existed; this worker's became the shared registry.
    Registered,
    /// The shared registry is this worker's.
    Matched,
    /// Another registry is in force; this worker claims and acknowledges nothing.
    Mismatch { generation: i64 },
}

/// Registers the worker's routes when no registry exists yet; never replaces one.
pub(crate) async fn register(
    pool: &PgPool,
    registry: &Registry,
) -> Result<Registration, sqlx::Error> {
    let inserted = sqlx::query(
        "INSERT INTO outbox_registry (consumers, event_types, schema_versions)
         VALUES ($1, $2, $3) ON CONFLICT (singleton) DO NOTHING",
    )
    .bind(&registry.consumers)
    .bind(&registry.event_types)
    .bind(&registry.schema_versions)
    .execute(pool)
    .await?;
    if inserted.rows_affected() == 1 {
        return Ok(Registration::Registered);
    }
    let (generation, same): (i64, bool) = sqlx::query_as(
        "SELECT generation,
                consumers = $1 AND event_types = $2 AND schema_versions = $3
         FROM outbox_registry",
    )
    .bind(&registry.consumers)
    .bind(&registry.event_types)
    .bind(&registry.schema_versions)
    .fetch_one(pool)
    .await?;
    Ok(if same {
        Registration::Matched
    } else {
        Registration::Mismatch { generation }
    })
}

/// Makes this registry the shared one. Workers still running the previous
/// registry stop claiming and acknowledging immediately. Audited.
pub(crate) async fn adopt(pool: &PgPool, registry: &Registry) -> Result<i64, sqlx::Error> {
    let mut transaction = pool.begin().await?;
    let generation: i64 = sqlx::query_scalar(
        "INSERT INTO outbox_registry (consumers, event_types, schema_versions)
         VALUES ($1, $2, $3)
         ON CONFLICT (singleton) DO UPDATE
         SET consumers = EXCLUDED.consumers, event_types = EXCLUDED.event_types,
             schema_versions = EXCLUDED.schema_versions,
             generation = outbox_registry.generation + 1, updated_at = clock_timestamp()
         RETURNING generation",
    )
    .bind(&registry.consumers)
    .bind(&registry.event_types)
    .bind(&registry.schema_versions)
    .fetch_one(&mut *transaction)
    .await?;
    operator_audit(
        &mut transaction,
        "outbox.registry.adopted",
        "outbox_registry",
        Uuid::nil(),
    )
    .await?;
    transaction.commit().await?;
    Ok(generation)
}

#[derive(sqlx::FromRow)]
pub(crate) struct Reconciled {
    pub completed: i64,
    pub dead: i64,
}

// Every statement that moves an event or commits a delivery requires the
// worker's registry to be the shared one ($R1 consumers, $R2 event types,
// $R3 schema versions).
macro_rules! registry_in_force {
    ($consumers:literal, $events:literal, $versions:literal) => {
        concat!(
            " AND EXISTS (SELECT 1 FROM outbox_registry r WHERE r.consumers = $",
            $consumers,
            "::text[] AND r.event_types = $",
            $events,
            "::text[] AND r.schema_versions = $",
            $versions,
            "::integer[])"
        )
    };
}

pub(crate) async fn reap_exhausted(
    pool: &PgPool,
    routes: &Routes,
    limit: i64,
    attempt_limit: i32,
) -> Result<Reconciled, sqlx::Error> {
    let mut transaction = pool.begin().await?;
    let exhausted: Vec<Uuid> = sqlx::query_scalar(concat!(
        "SELECT event_id FROM outbox_events e
         WHERE (
             (e.state = 'processing' AND e.lease_expires_at <= statement_timestamp())
             OR (e.state = 'pending' AND e.next_attempt_at <= statement_timestamp())
         ) AND e.attempt_count >= $4
           AND EXISTS (
              SELECT 1 FROM unnest($1::text[], $2::integer[]) AS route(event_type, schema_version)
              WHERE route.event_type = e.event_type AND route.schema_version = e.schema_version
           )",
        registry_in_force!("5", "6", "7"),
        " ORDER BY e.next_attempt_at, e.event_id
         LIMIT $3
         FOR NO KEY UPDATE OF e SKIP LOCKED"
    ))
    .bind(&routes.event_types)
    .bind(&routes.schema_versions)
    .bind(limit)
    .bind(attempt_limit)
    .bind(&routes.registry.consumers)
    .bind(&routes.registry.event_types)
    .bind(&routes.registry.schema_versions)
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
    sqlx::query_as(concat!(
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
              -- Completed and operator-skipped predecessors no longer block.
              AND NOT EXISTS (
                 SELECT 1 FROM outbox_events older
                 WHERE older.aggregate_type = e.aggregate_type
                   AND older.aggregate_id = e.aggregate_id
                   AND older.state NOT IN ('completed', 'skipped')
                   AND (older.aggregate_version, older.event_id) < (e.aggregate_version, e.event_id)
                   AND EXISTS (
                      SELECT 1 FROM unnest($1::text[], $2::integer[]) AS route(event_type, schema_version)
                      WHERE route.event_type = older.event_type
                        AND route.schema_version = older.schema_version
                   )
              )",
        registry_in_force!("8", "9", "10"),
        " ORDER BY e.next_attempt_at, e.event_id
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
                   e.attempt_count, e.lease_owner, e.lease_token"
    ))
    .bind(&routes.event_types)
    .bind(&routes.schema_versions)
    .bind(limit)
    .bind(attempt_limit)
    .bind(worker_id)
    .bind(Uuid::now_v7())
    .bind(lease_ms)
    .bind(&routes.registry.consumers)
    .bind(&routes.registry.event_types)
    .bind(&routes.registry.schema_versions)
    .fetch_all(pool)
    .await
}

/// Bounds every statement and lock wait of the delivery transaction, and the
/// time it may sit idle, by the claim's remaining lease. A stuck statement
/// then ends when the lease does instead of stalling the worker and the
/// worker that takes the event over.
pub(crate) async fn limit_delivery(
    connection: &mut PgConnection,
    remaining: Duration,
) -> Result<(), sqlx::Error> {
    let limit = format!("{}ms", remaining.as_millis().max(1));
    sqlx::query(
        "SELECT set_config('statement_timeout', $1, true),
                set_config('lock_timeout', $1, true),
                set_config('idle_in_transaction_session_timeout', $1, true)",
    )
    .bind(limit)
    .execute(connection)
    .await?;
    Ok(())
}

/// Undoes session state a consumer may have changed through SQL functions
/// (`set_config(..., false)`, session advisory locks) before the connection
/// returns to the pool. Runs inside the delivery transaction, before the fence.
pub(crate) async fn reset_session(connection: &mut PgConnection) -> Result<(), sqlx::Error> {
    sqlx::raw_sql("RESET ALL; SELECT pg_advisory_unlock_all()")
        .execute(connection)
        .await?;
    Ok(())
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

/// Detects a delivery transaction that was ended inside the handler, which
/// would commit effects outside the lease fence.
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
    routes: &Routes,
) -> Result<bool, sqlx::Error> {
    let current: Option<Uuid> = sqlx::query_scalar(concat!(
        "SELECT event_id FROM outbox_events
         WHERE event_id = $1 AND state = 'processing' AND lease_owner = $2 AND lease_token = $3
           AND lease_expires_at > clock_timestamp()",
        registry_in_force!("4", "5", "6"),
        " FOR NO KEY UPDATE"
    ))
    .bind(event.event_id)
    .bind(event.lease_owner)
    .bind(event.lease_token)
    .bind(&routes.registry.consumers)
    .bind(&routes.registry.event_types)
    .bind(&routes.registry.schema_versions)
    .fetch_optional(connection)
    .await?;
    Ok(current.is_some())
}

pub(crate) async fn finish(
    pool: &PgPool,
    event: &ClaimedEvent,
    routes: &Routes,
    state: &str,
    failure: Option<&str>,
    retry_delay_ms: i64,
) -> Result<bool, sqlx::Error> {
    let result = sqlx::query(concat!(
        "UPDATE outbox_events
         SET state = $4, last_failure = $5,
             processed_at = CASE WHEN $4 IN ('completed', 'dead') THEN clock_timestamp() END,
             next_attempt_at = CASE WHEN $4 = 'pending'
                 THEN clock_timestamp() + $6::bigint * INTERVAL '1 millisecond' ELSE next_attempt_at END,
             lease_owner = NULL, lease_token = NULL, lease_expires_at = NULL
         WHERE event_id = $1 AND state = 'processing' AND lease_owner = $2 AND lease_token = $3
           AND lease_expires_at > clock_timestamp()",
        registry_in_force!("7", "8", "9")
    ))
    .bind(event.event_id)
    .bind(event.lease_owner)
    .bind(event.lease_token)
    .bind(state)
    .bind(failure)
    .bind(retry_delay_ms)
    .bind(&routes.registry.consumers)
    .bind(&routes.registry.event_types)
    .bind(&routes.registry.schema_versions)
    .execute(pool)
    .await?;
    Ok(result.rows_affected() == 1)
}

/// What one retention batch removed.
#[derive(Debug, Default, PartialEq, Eq, sqlx::FromRow)]
pub struct Purged {
    /// Completed or skipped events, with their inbox receipts.
    pub finished: i64,
    /// Events never attempted whose type no registered subscriber handles.
    pub unrouted: i64,
}

/// Removes one bounded batch of events older than `retention`:
///
/// - completed and skipped events, with their inbox receipts. Both states are
///   terminal and event IDs are never reused, so nothing removed here can be
///   delivered again;
/// - events never attempted whose type and schema version no route of the
///   shared registry covers (with no registry, none is covered). A subscriber
///   registered later receives only the backlog younger than `retention`.
///
/// Pending, processing and dead events of routed types, and their receipts,
/// are never removed: they still carry ordering and deduplication.
pub async fn purge(pool: &PgPool, retention: Duration, limit: u32) -> Result<Purged, sqlx::Error> {
    sqlx::query_as(
        "WITH victims AS (
            SELECT e.event_id, e.state FROM outbox_events e
            WHERE (
                e.state IN ('completed', 'skipped')
                AND e.processed_at < clock_timestamp() - $1::bigint * INTERVAL '1 millisecond'
            ) OR (
                e.state = 'pending' AND e.attempt_count = 0
                AND e.created_at < clock_timestamp() - $1::bigint * INTERVAL '1 millisecond'
                AND NOT EXISTS (
                    SELECT 1 FROM outbox_registry r,
                         unnest(r.event_types, r.schema_versions) AS route(event_type, schema_version)
                    WHERE route.event_type = e.event_type AND route.schema_version = e.schema_version
                )
            )
            ORDER BY e.event_id
            LIMIT $2
            FOR UPDATE OF e SKIP LOCKED
         ), receipts AS (
            DELETE FROM consumer_inbox i USING victims v WHERE i.event_id = v.event_id
         ), removed AS (
            DELETE FROM outbox_events e USING victims v WHERE e.event_id = v.event_id
            RETURNING v.state
         )
         SELECT count(*) FILTER (WHERE state <> 'pending') AS finished,
                count(*) FILTER (WHERE state = 'pending') AS unrouted
         FROM removed",
    )
    .bind(i64::try_from(retention.as_millis()).unwrap_or(i64::MAX))
    .bind(i64::from(limit.max(1)))
    .fetch_one(pool)
    .await
}
