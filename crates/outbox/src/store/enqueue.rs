//! Appending events inside a command's transaction.

use super::*;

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
