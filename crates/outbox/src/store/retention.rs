//! Removing finished and unrouted events after the retention period.

use super::*;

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
