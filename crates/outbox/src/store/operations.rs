//! Operator views and recovery: queue status, dead letters, replay and skip.

use super::*;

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
pub(crate) async fn operator_audit(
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
