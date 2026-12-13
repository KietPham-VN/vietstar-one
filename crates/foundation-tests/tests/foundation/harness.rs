//! Shared fixtures for the tests in this binary.

pub(crate) use std::{
    sync::{Arc, atomic::AtomicBool},
    time::Duration,
};

pub(crate) use sqlx::PgPool;

pub(crate) use crate::support::{
    Fault, Increment, ProjectionConsumer, TestResult, context, create, enqueue_unsubscribed,
    expire_lease, make_due, outbox_state, prepare, projection, run_pipeline, submit,
};

pub(crate) use tokio::sync::{Notify, oneshot};

pub(crate) use vietstar_application::ApplicationError;

pub(crate) use vietstar_outbox::{
    Purged, RecoveryError, Registration, Worker, WorkerConfig, WorkerError, dead_letters, purge,
    queue_status, replay_dead, skip_dead,
};

pub(crate) use vietstar_shared_kernel::{Actor, CorrelationId, ExecutionContext, RequestId};

pub(crate) fn config() -> WorkerConfig {
    WorkerConfig {
        batch_size: 2,
        max_concurrency: 2,
        poll_interval: Duration::from_millis(25),
        lease_duration: Duration::from_secs(30),
        max_attempts: 3,
        retry_base: Duration::from_secs(5),
        retry_cap: Duration::from_secs(30),
    }
}

pub(crate) async fn operator_audits(
    pool: &PgPool,
    resource: uuid::Uuid,
) -> sqlx::Result<Vec<String>> {
    sqlx::query_scalar(
        "SELECT action FROM audit_records WHERE resource_id = $1 AND actor_id IS NULL
         ORDER BY occurred_at, id",
    )
    .bind(resource)
    .fetch_all(pool)
    .await
}

pub(crate) async fn event_id(
    pool: &PgPool,
    id: vietstar_shared_kernel::AggregateId,
    version: i64,
) -> sqlx::Result<uuid::Uuid> {
    sqlx::query_scalar(
        "SELECT event_id FROM outbox_events WHERE aggregate_id = $1 AND aggregate_version = $2",
    )
    .bind(id.as_uuid())
    .bind(version)
    .fetch_one(pool)
    .await
}
