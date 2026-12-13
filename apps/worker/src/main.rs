use sqlx::{PgPool, postgres::PgPoolOptions};
use std::{error::Error, io, str::FromStr, time::Duration};
use tokio::sync::watch;
use uuid::Uuid;
use vietstar_database::sqlstate;
use vietstar_idempotency::{IdempotencyError, MAX_CLEANUP_BATCH, cleanup_expired};
use vietstar_outbox::{
    ClaimedEvent, Consumer, DeliveryTx, HandlerError, MAX_DEAD_LETTER_PAGE, RecoveryError,
    Registration, Subscription, Worker, WorkerConfig, dead_letters, purge, queue_status,
    replay_dead, skip_dead,
};

const USAGE: &str = "usage: vietstar-worker [--status | --dead-letters
    | --replay <event-id> --reason <text> --confirm
    | --skip <event-id> --reason <text> --confirm
    | --adopt-registry --confirm]";

/// Events removed per retention statement.
const PURGE_BATCH: u32 = 1_000;

// Future bounded contexts register handlers here as variants. An empty registry
// leaves every event pending until its real consumer has been deployed.
enum RegisteredConsumer {}

impl Consumer for RegisteredConsumer {
    fn subscription(&self) -> Subscription<'_> {
        match *self {}
    }

    async fn handle<'a>(
        &'a self,
        _event: &'a ClaimedEvent,
        _transaction: &'a mut DeliveryTx,
    ) -> Result<(), HandlerError> {
        match *self {}
    }
}

enum Mode {
    Run,
    Status,
    DeadLetters,
    Replay(Uuid, String),
    Skip(Uuid, String),
    AdoptRegistry,
}

fn consumers() -> Vec<RegisteredConsumer> {
    Vec::new()
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn Error + Send + Sync>> {
    tracing_subscriber::fmt()
        .with_env_filter(log_filter())
        .init();
    let arguments: Vec<_> = std::env::args().skip(1).collect();
    let mode = match arguments.iter().map(String::as_str).collect::<Vec<_>>()[..] {
        [] => Mode::Run,
        ["--status"] => Mode::Status,
        ["--dead-letters"] => Mode::DeadLetters,
        ["--replay", id, "--reason", reason, "--confirm"] => {
            Mode::Replay(event_id(id)?, reason.to_owned())
        }
        ["--skip", id, "--reason", reason, "--confirm"] => {
            Mode::Skip(event_id(id)?, reason.to_owned())
        }
        ["--adopt-registry", "--confirm"] => Mode::AdoptRegistry,
        ["--replay" | "--skip", ..] | ["--adopt-registry"] => {
            return Err(invalid_input(
                "this changes the outbox; give --reason <text> where required and repeat the command with --confirm",
            )
            .into());
        }
        _ => return Err(invalid_input(USAGE).into()),
    };
    let database_url =
        std::env::var("DATABASE_URL").map_err(|_| invalid_input("DATABASE_URL is required"))?;
    if !matches!(mode, Mode::Run) {
        let pool = PgPoolOptions::new()
            .max_connections(1)
            .connect(&database_url)
            .await
            .map_err(database_error)?;
        let result = operate(&pool, mode).await;
        pool.close().await;
        return result;
    }

    let config = worker_config()?;
    let cleanup_interval = interval("VIETSTAR_RECEIPT_CLEANUP_MS", Duration::from_secs(300))?;
    if cleanup_interval.is_zero() {
        return Err(invalid_setting("VIETSTAR_RECEIPT_CLEANUP_MS").into());
    }
    let retention = Duration::from_secs(
        setting("VIETSTAR_OUTBOX_RETENTION_HOURS", 168u64)?.saturating_mul(3600),
    );
    if retention.is_zero() {
        return Err(invalid_setting("VIETSTAR_OUTBOX_RETENTION_HOURS").into());
    }
    // One connection per concurrent delivery, one for claiming and one for receipt cleanup.
    let pool = PgPoolOptions::new()
        .max_connections((config.max_concurrency.min(64) + 2) as u32)
        .connect(&database_url)
        .await
        .map_err(database_error)?;
    let worker = Worker::new(pool.clone(), consumers(), config)?;
    match worker.register().await.map_err(database_error)? {
        Registration::Registered => tracing::info!("outbox subscriber registry recorded"),
        Registration::Matched => {}
        Registration::Mismatch { generation } => {
            return Err(invalid_input(&format!(
                "the shared outbox registry (generation {generation}) differs from this build's subscribers; stop the other workers and run --adopt-registry --confirm"
            ))
            .into());
        }
    }

    let (stop, stopped) = watch::channel(false);
    tokio::spawn(async move {
        if let Err(error) = shutdown_signal().await {
            tracing::error!(error_kind = ?error.kind(), "could not wait for a shutdown signal");
        }
        let _ = stop.send(true);
    });
    let cleanup = tokio::spawn(clean_up(
        pool.clone(),
        cleanup_interval,
        retention,
        stopped.clone(),
    ));
    worker.run_until(wait_for_stop(stopped)).await;
    if cleanup.await.is_err() {
        tracing::error!("receipt cleanup task ended abnormally");
    }
    pool.close().await;
    tracing::info!("outbox worker stopped");
    Ok(())
}

async fn operate(pool: &PgPool, mode: Mode) -> Result<(), Box<dyn Error + Send + Sync>> {
    match mode {
        Mode::Status => {
            let counts = queue_status(pool).await.map_err(database_error)?;
            println!(
                "pending={} processing={} completed={} dead={} skipped={}",
                counts.pending, counts.processing, counts.completed, counts.dead, counts.skipped
            );
        }
        Mode::DeadLetters => {
            let dead = dead_letters(pool, MAX_DEAD_LETTER_PAGE)
                .await
                .map_err(database_error)?;
            for event in &dead {
                println!(
                    "{} {}:{} v{} {}@{} attempts={} replays={} failure={} at={}",
                    event.event_id,
                    event.aggregate_type,
                    event.aggregate_id,
                    event.aggregate_version,
                    event.event_type,
                    event.schema_version,
                    event.attempt_count,
                    event.replay_count,
                    event.last_failure,
                    event.processed_at.to_rfc3339(),
                );
            }
            println!(
                "dead={} (oldest first, at most {MAX_DEAD_LETTER_PAGE})",
                dead.len()
            );
        }
        Mode::Replay(event_id, reason) => {
            replay_dead(pool, event_id, &reason)
                .await
                .map_err(recovery_error)?;
            tracing::warn!(%event_id, "dead outbox event returned to the queue by an operator");
            println!("replayed {event_id}");
        }
        Mode::Skip(event_id, reason) => {
            skip_dead(pool, event_id, &reason)
                .await
                .map_err(recovery_error)?;
            tracing::warn!(%event_id, "dead outbox event skipped by an operator");
            println!("skipped {event_id}; subscribers that had not processed it never will");
        }
        Mode::AdoptRegistry => {
            let worker = Worker::new(pool.clone(), consumers(), WorkerConfig::default())?;
            let generation = worker.adopt_registry().await.map_err(database_error)?;
            tracing::warn!(
                generation,
                "outbox subscriber registry adopted by an operator"
            );
            println!("registry generation {generation} is now in force");
        }
        Mode::Run => unreachable!("the worker loop is not an operator command"),
    }
    Ok(())
}

/// Runs the cleanup jobs right away and then every `every`: expired command
/// receipts, old outbox events and expired identity records.
async fn clean_up(
    pool: PgPool,
    every: Duration,
    retention: Duration,
    mut stopped: watch::Receiver<bool>,
) {
    let mut delay = Duration::ZERO;
    loop {
        tokio::select! {
            biased;
            _ = stopped.wait_for(|stopped| *stopped) => return,
            () = tokio::time::sleep(delay) => {}
        }
        delay = every;
        remove_expired_receipts(&pool, &stopped).await;
        purge_old_events(&pool, retention, &stopped).await;
        remove_expired_identity_records(&pool).await;
    }
}

/// Expired command receipts, in bounded batches until one comes back short.
async fn remove_expired_receipts(pool: &PgPool, stopped: &watch::Receiver<bool>) {
    let mut removed = 0u64;
    loop {
        let batch = match pool.acquire().await {
            Ok(mut connection) => cleanup_expired(&mut connection, MAX_CLEANUP_BATCH).await,
            Err(error) => Err(error.into()),
        };
        match batch {
            Ok(count) => {
                removed += count;
                if count < u64::from(MAX_CLEANUP_BATCH) || *stopped.borrow() {
                    break;
                }
            }
            Err(error) => {
                let sqlstate = match &error {
                    IdempotencyError::Database(error) => sqlstate(error),
                    _ => None,
                };
                tracing::warn!(?sqlstate, "expired receipt cleanup failed");
                break;
            }
        }
    }
    if removed > 0 {
        tracing::info!(removed, "expired command receipts removed");
    }
}

/// Outbox events past retention, in bounded batches until one comes back short.
async fn purge_old_events(pool: &PgPool, retention: Duration, stopped: &watch::Receiver<bool>) {
    let (mut finished, mut unrouted) = (0, 0);
    loop {
        match purge(pool, retention, PURGE_BATCH).await {
            Ok(batch) => {
                finished += batch.finished;
                unrouted += batch.unrouted;
                if batch.finished + batch.unrouted < i64::from(PURGE_BATCH) || *stopped.borrow() {
                    break;
                }
            }
            Err(error) => {
                tracing::warn!(sqlstate = ?sqlstate(&error), "outbox retention failed");
                break;
            }
        }
    }
    if finished + unrouted > 0 {
        tracing::info!(finished, unrouted, "old outbox events removed");
    }
}

/// Ended sessions, used or expired links and idle throttling rows.
async fn remove_expired_identity_records(pool: &PgPool) {
    match vietstar_identity::maintenance::cleanup(pool, 1_000).await {
        Ok(report) if report.sessions + report.tokens + report.throttles > 0 => {
            tracing::info!(
                sessions = report.sessions,
                tokens = report.tokens,
                throttles = report.throttles,
                "expired identity records removed"
            );
        }
        Ok(_) => {}
        Err(error) => tracing::warn!(error = error.code(), "identity cleanup failed"),
    }
}

async fn wait_for_stop(mut stopped: watch::Receiver<bool>) {
    let _ = stopped.wait_for(|stopped| *stopped).await;
}

fn event_id(value: &str) -> io::Result<Uuid> {
    Uuid::parse_str(value).map_err(|_| invalid_input("invalid event ID"))
}

fn recovery_error(error: RecoveryError) -> io::Error {
    match error {
        RecoveryError::Database(error) => database_error(error),
        refused => invalid_input(&refused.to_string()),
    }
}

fn worker_config() -> io::Result<WorkerConfig> {
    let default = WorkerConfig::default();
    Ok(WorkerConfig {
        batch_size: setting("VIETSTAR_WORKER_BATCH_SIZE", default.batch_size)?,
        max_concurrency: setting("VIETSTAR_WORKER_CONCURRENCY", default.max_concurrency)?,
        max_attempts: setting("VIETSTAR_WORKER_MAX_ATTEMPTS", default.max_attempts)?,
        poll_interval: interval("VIETSTAR_WORKER_POLL_MS", default.poll_interval)?,
        lease_duration: interval("VIETSTAR_WORKER_LEASE_MS", default.lease_duration)?,
        retry_base: interval("VIETSTAR_WORKER_RETRY_BASE_MS", default.retry_base)?,
        retry_cap: interval("VIETSTAR_WORKER_RETRY_CAP_MS", default.retry_cap)?,
    })
}

fn setting<T: FromStr>(name: &str, default: T) -> io::Result<T> {
    match std::env::var(name) {
        Ok(value) => value.parse().map_err(|_| invalid_setting(name)),
        Err(std::env::VarError::NotPresent) => Ok(default),
        Err(_) => Err(invalid_setting(name)),
    }
}

fn interval(name: &str, default: Duration) -> io::Result<Duration> {
    setting(name, default.as_millis() as u64).map(Duration::from_millis)
}

fn invalid_setting(name: &str) -> io::Error {
    invalid_input(&format!("invalid {name}"))
}

fn invalid_input(message: &str) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidInput, message.to_owned())
}

fn database_error(error: sqlx::Error) -> io::Error {
    tracing::error!(sqlstate = ?sqlstate(&error), "outbox database check failed");
    io::Error::other("outbox database unavailable; check the local database and migrations")
}

async fn shutdown_signal() -> io::Result<()> {
    #[cfg(unix)]
    {
        let mut terminate =
            tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())?;
        tokio::select! {
            result = tokio::signal::ctrl_c() => result,
            _ = terminate.recv() => Ok(()),
        }
    }
    #[cfg(not(unix))]
    tokio::signal::ctrl_c().await
}

/// `RUST_LOG` directives, `info` when unset or invalid.
fn log_filter() -> tracing_subscriber::EnvFilter {
    tracing_subscriber::EnvFilter::try_from_default_env()
        .unwrap_or_else(|_| tracing_subscriber::EnvFilter::new("info"))
}
