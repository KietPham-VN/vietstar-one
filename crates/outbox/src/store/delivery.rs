//! The delivery protocol: reaping, claiming, fencing and finishing events.
//! The `deliver` and `claim` statements are architecture exception E5.

use super::*;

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
