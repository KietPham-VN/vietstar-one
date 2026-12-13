use crate::{
    delivery::DeliveryTx,
    store::{self, ClaimedEvent, Registration, Routes},
};
use futures_util::{StreamExt, stream};
use sqlx::PgPool;
use std::{
    collections::HashSet,
    future::Future,
    sync::atomic::{AtomicBool, Ordering},
    time::Duration,
};
use thiserror::Error;
use tokio::time::Instant;
use tracing::Instrument;
use uuid::Uuid;

#[derive(Debug, Clone)]
pub struct WorkerConfig {
    pub batch_size: u32,
    pub max_concurrency: usize,
    pub poll_interval: Duration,
    pub lease_duration: Duration,
    pub max_attempts: i32,
    pub retry_base: Duration,
    pub retry_cap: Duration,
}

impl WorkerConfig {
    /// Positive limits, concurrency in 1..=64, and intervals in
    /// 1 ms..=31 days with the retry base not above the cap.
    pub fn validate(&self) -> Result<(), ConfigError> {
        if self.batch_size == 0
            || !(1..=64).contains(&self.max_concurrency)
            || self.max_attempts < 1
        {
            return Err(ConfigError::Limits);
        }
        const MAX_INTERVAL: Duration = Duration::from_secs(31 * 24 * 60 * 60);
        let intervals = [
            self.poll_interval,
            self.lease_duration,
            self.retry_base,
            self.retry_cap,
        ];
        if intervals
            .iter()
            .any(|interval| !(Duration::from_millis(1)..=MAX_INTERVAL).contains(interval))
            || self.retry_base > self.retry_cap
        {
            return Err(ConfigError::Intervals);
        }
        Ok(())
    }
}

impl Default for WorkerConfig {
    fn default() -> Self {
        Self {
            batch_size: 4,
            max_concurrency: 4,
            poll_interval: Duration::from_secs(1),
            lease_duration: Duration::from_secs(30),
            max_attempts: 8,
            retry_base: Duration::from_secs(1),
            retry_cap: Duration::from_secs(300),
        }
    }
}

#[derive(Debug, Error)]
pub enum ConfigError {
    #[error("batch size and maximum attempts must be positive, with concurrency in 1..=64")]
    Limits,
    #[error("intervals must be in 1 ms..=31 days and the retry base must not exceed the cap")]
    Intervals,
    #[error(
        "subscription names and event types must be trimmed, nonempty and at most 200 characters, with schema versions in 1..=65535"
    )]
    InvalidSubscription,
    #[error("duplicate consumer registration for one event type and schema version")]
    DuplicateSubscription,
}

/// Consumer identity is a stable identifier. Deployments of the same version share it.
#[derive(Debug, Clone, Copy)]
pub struct Subscription<'a> {
    pub consumer: &'a str,
    pub event_type: &'a str,
    pub schema_version: i32,
}

/// Transactional consumers make their database effects through the supplied
/// [`DeliveryTx`], which commits with the inbox receipt under the lease fence.
/// A consumer must not perform external effects inside this transaction.
pub trait Consumer: Send + Sync {
    fn subscription(&self) -> Subscription<'_>;

    fn handle<'a>(
        &'a self,
        event: &'a ClaimedEvent,
        transaction: &'a mut DeliveryTx,
    ) -> impl Future<Output = Result<(), HandlerError>> + Send + 'a;
}

#[derive(Debug, Error)]
pub enum HandlerError {
    #[error("retryable consumer failure")]
    Retryable,
    #[error("permanent consumer failure")]
    Permanent,
    #[error("database consumer failure")]
    Database(#[from] sqlx::Error),
}

#[derive(Debug, Error)]
pub enum WorkerError {
    #[error("outbox database failure")]
    Database(#[from] sqlx::Error),
    /// Another subscriber registry is in force. This worker claims and
    /// acknowledges nothing until an operator adopts its registry.
    #[error("the shared outbox registry (generation {generation}) differs from this worker's")]
    RegistryMismatch { generation: i64 },
}

#[derive(Debug, Default, PartialEq, Eq)]
pub struct RunStats {
    pub claimed: u64,
    pub completed: u64,
    pub retried: u64,
    pub dead_lettered: u64,
    pub lease_lost: u64,
}

pub struct Worker<C> {
    pool: PgPool,
    consumers: Vec<C>,
    routes: Routes,
    id: Uuid,
    config: WorkerConfig,
    registered: AtomicBool,
}

impl<C: Consumer> Worker<C> {
    pub fn new(pool: PgPool, consumers: Vec<C>, config: WorkerConfig) -> Result<Self, ConfigError> {
        config.validate()?;
        let routes = Routes::from_subscriptions(consumers.iter().map(Consumer::subscription))?;
        Ok(Self {
            pool,
            consumers,
            routes,
            id: Uuid::now_v7(),
            config,
            registered: AtomicBool::new(false),
        })
    }

    /// Compares this worker's subscriptions with the shared registry, creating
    /// it when none exists. Never replaces another registry: see [`Self::adopt_registry`].
    pub async fn register(&self) -> Result<Registration, sqlx::Error> {
        if self.consumers.is_empty() {
            return Ok(Registration::Matched);
        }
        let registration = store::register(&self.pool, &self.routes.registry).await?;
        self.registered.store(
            !matches!(registration, Registration::Mismatch { .. }),
            Ordering::SeqCst,
        );
        Ok(registration)
    }

    /// Operator action for deploying a changed set of subscriptions: makes this
    /// worker's registry the shared one, audited. Workers still running the old
    /// registry stop claiming and acknowledging at once, so stop them first.
    pub async fn adopt_registry(&self) -> Result<i64, sqlx::Error> {
        let generation = store::adopt(&self.pool, &self.routes.registry).await?;
        self.registered.store(true, Ordering::SeqCst);
        Ok(generation)
    }

    /// Claim only as many events as can start immediately. Each aggregate has
    /// at most one eligible event, across all worker instances.
    pub async fn run_once(&self) -> Result<RunStats, WorkerError> {
        if self.consumers.is_empty() {
            return Ok(RunStats::default());
        }
        if !self.registered.load(Ordering::SeqCst)
            && let Registration::Mismatch { generation } = self.register().await?
        {
            return Err(WorkerError::RegistryMismatch { generation });
        }
        let limit = i64::from(self.config.batch_size).min(self.config.max_concurrency as i64);
        let reconciled =
            store::reap_exhausted(&self.pool, &self.routes, limit, self.config.max_attempts)
                .await?;
        if reconciled.dead > 0 {
            tracing::warn!(worker_id = %self.id, count = reconciled.dead, "exhausted outbox events dead-lettered");
        }
        // Taken before the claim, so it never outlives the lease the database grants.
        let lease_deadline = Instant::now() + self.config.lease_duration;
        let events = store::claim(
            &self.pool,
            &self.routes,
            self.id,
            limit,
            self.config.max_attempts,
            self.config.lease_duration.as_millis() as i64,
        )
        .await?;
        if events.is_empty() {
            // Idle: confirm the shared registry again on the next run, so a
            // worker an operator has superseded reports it instead of idling.
            self.registered.store(false, Ordering::SeqCst);
        }
        let mut stats = RunStats {
            claimed: events.len() as u64,
            dead_lettered: reconciled.dead as u64,
            completed: reconciled.completed as u64,
            ..RunStats::default()
        };
        let results = stream::iter(events)
            .map(|event| async move {
                let span = tracing::info_span!(
                    "outbox_event",
                    event_id = %event.event_id,
                    aggregate_id = %event.aggregate_id,
                    aggregate_version = event.aggregate_version,
                    correlation_id = %event.correlation_id,
                    causation_id = ?event.causation_id,
                    attempt = event.attempt_count,
                );
                self.process(event, lease_deadline).instrument(span).await
            })
            .buffer_unordered(self.config.max_concurrency);
        tokio::pin!(results);

        let mut error = None;
        while let Some(result) = results.next().await {
            match result {
                Ok(Outcome::Completed) => stats.completed += 1,
                Ok(Outcome::Retried) => stats.retried += 1,
                Ok(Outcome::Dead) => stats.dead_lettered += 1,
                Ok(Outcome::LeaseLost) => stats.lease_lost += 1,
                Err(failure) => {
                    error.get_or_insert(failure);
                }
            }
        }
        if stats.claimed > 0 || stats.dead_lettered > 0 || stats.completed > 0 {
            tracing::info!(worker_id = %self.id, ?stats, "outbox batch processed");
        }
        error.map_or(Ok(stats), |error| Err(error.into()))
    }

    /// Poll without spinning. On shutdown, stop claiming and drain the active batch.
    pub async fn run_until(&self, shutdown: impl Future<Output = ()>) {
        if self.consumers.is_empty() {
            tracing::info!("no outbox subscriptions registered; worker is idle");
            shutdown.await;
            return;
        }
        tokio::pin!(shutdown);
        let full = u64::from(self.config.batch_size).min(self.config.max_concurrency as u64);
        let mut delay = Duration::ZERO;
        loop {
            tokio::select! {
                biased;
                () = &mut shutdown => break,
                () = tokio::time::sleep(delay) => {}
            }
            delay = match self.run_once().await {
                // A full batch suggests more due work: claim again at once.
                Ok(stats) if stats.claimed >= full => Duration::ZERO,
                Ok(_) => self.config.poll_interval,
                Err(WorkerError::RegistryMismatch { generation }) => {
                    tracing::error!(
                        worker_id = %self.id,
                        generation,
                        "this worker's subscriptions differ from the shared outbox registry; it processes nothing until an operator adopts one registry"
                    );
                    REGISTRY_RETRY.max(self.config.poll_interval)
                }
                Err(WorkerError::Database(error)) => {
                    let sqlstate = vietstar_database::sqlstate(&error);
                    tracing::warn!(worker_id = %self.id, ?sqlstate, "outbox batch encountered a database failure");
                    self.config.poll_interval
                }
            };
        }
    }

    async fn process(
        &self,
        event: ClaimedEvent,
        lease_deadline: Instant,
    ) -> Result<Outcome, sqlx::Error> {
        let mut failure = None;
        for (index, consumer) in self.consumers.iter().enumerate() {
            if self.routes.event_types[index] != event.event_type
                || self.routes.schema_versions[index] != event.schema_version
            {
                continue;
            }
            let identity = &self.routes.consumers[index];
            match self
                .deliver(consumer, identity, &event, lease_deadline)
                .await
            {
                Ok(true) => {}
                Ok(false) => return Ok(Outcome::LeaseLost),
                Err(error) => {
                    let code = error.failure();
                    let sqlstate = match &error {
                        HandlerError::Database(error) => vietstar_database::sqlstate(error),
                        _ => None,
                    };
                    tracing::warn!(
                        consumer = identity,
                        failure = code,
                        ?sqlstate,
                        "outbox delivery failed"
                    );
                    if failure != Some("handler_permanent") {
                        failure = Some(code);
                    }
                }
            }
        }

        let entropy = (event.lease_token.as_u128() ^ event.event_id.as_u128()) as u64;
        let (state, outcome, delay) = decide(failure, event.attempt_count, &self.config, entropy);
        if !store::finish(&self.pool, &event, &self.routes, state, failure, delay).await? {
            tracing::debug!("event lease lost before acknowledgement");
            return Ok(Outcome::LeaseLost);
        }
        match outcome {
            Outcome::Dead => tracing::warn!(failure, "outbox event dead-lettered"),
            Outcome::Retried => {
                tracing::info!(retry_after_ms = delay, failure, "outbox retry scheduled")
            }
            _ => {}
        }
        Ok(outcome)
    }

    async fn deliver(
        &self,
        consumer: &C,
        identity: &str,
        event: &ClaimedEvent,
        lease_deadline: Instant,
    ) -> Result<bool, HandlerError> {
        let remaining = lease_deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            return Ok(false);
        }
        let mut transaction = self.pool.begin().await?;
        store::limit_delivery(&mut transaction, remaining).await?;
        if let Some(transaction_id) =
            store::begin_delivery(&mut transaction, event, identity).await?
        {
            let mut delivery = DeliveryTx::new(transaction);
            // Bound every subscriber by the claim's lease, not a fresh timeout each.
            let result =
                tokio::time::timeout_at(lease_deadline, consumer.handle(event, &mut delivery))
                    .await
                    .unwrap_or(Err(HandlerError::Retryable));
            let misused;
            (transaction, misused) = delivery.into_parts();
            // Checked on every outcome: effects committed early must never be
            // retried as if they had rolled back.
            let escaped = !store::same_transaction(&mut transaction, &transaction_id).await?;
            if misused || escaped {
                tracing::error!(
                    consumer = identity,
                    escaped,
                    "consumer tried to control its delivery transaction; the event is dead-lettered"
                );
                transaction.rollback().await?;
                return Err(HandlerError::Permanent);
            }
            if let Err(error) = result {
                transaction.rollback().await?;
                return Err(error);
            }
            store::reset_session(&mut transaction).await?;
        }
        if !store::fence_delivery(&mut transaction, event, &self.routes).await? {
            transaction.rollback().await?;
            return Ok(false);
        }
        transaction.commit().await?;
        Ok(true)
    }
}

impl Routes {
    /// Validates subscriptions, in delivery order, and seals their routes.
    fn from_subscriptions<'a>(
        subscriptions: impl Iterator<Item = Subscription<'a>>,
    ) -> Result<Self, ConfigError> {
        let mut identities = HashSet::new();
        let mut routes = Routes::default();
        for subscription in subscriptions {
            if !(1..=65535).contains(&subscription.schema_version)
                || [subscription.consumer, subscription.event_type]
                    .into_iter()
                    .any(|label| {
                        label.is_empty() || label.trim() != label || label.chars().count() > 200
                    })
            {
                return Err(ConfigError::InvalidSubscription);
            }
            let event = (subscription.event_type, subscription.schema_version);
            if !identities.insert((subscription.consumer, event)) {
                return Err(ConfigError::DuplicateSubscription);
            }
            routes.event_types.push(event.0.to_owned());
            routes.schema_versions.push(event.1);
            routes.consumers.push(subscription.consumer.to_owned());
        }
        routes.seal();
        Ok(routes)
    }
}

impl HandlerError {
    fn failure(&self) -> &'static str {
        match self {
            Self::Retryable => "handler_retryable",
            Self::Permanent => "handler_permanent",
            Self::Database(_) => "database_error",
        }
    }
}

#[derive(Debug, PartialEq, Eq)]
enum Outcome {
    Completed,
    Retried,
    Dead,
    LeaseLost,
}

/// How long a worker with a mismatched registry waits before checking again.
const REGISTRY_RETRY: Duration = Duration::from_secs(30);

/// The state an attempt leaves its event in: completed without failure,
/// dead after a permanent failure or the last attempt, otherwise pending
/// again after a jittered, capped exponential delay in milliseconds.
fn decide(
    failure: Option<&'static str>,
    attempt: i32,
    config: &WorkerConfig,
    entropy: u64,
) -> (&'static str, Outcome, i64) {
    match failure {
        None => ("completed", Outcome::Completed, 0),
        Some(code) if code == "handler_permanent" || attempt >= config.max_attempts => {
            ("dead", Outcome::Dead, 0)
        }
        Some(_) => (
            "pending",
            Outcome::Retried,
            retry_ms(config, attempt, entropy),
        ),
    }
}

fn retry_ms(config: &WorkerConfig, attempt: i32, entropy: u64) -> i64 {
    let exponent = (attempt.saturating_sub(1)).clamp(0, 62);
    let delay = (config.retry_base.as_millis() as i64)
        .saturating_mul(1i64 << exponent)
        .min(config.retry_cap.as_millis() as i64);
    let minimum = (delay / 2).max(1);
    minimum + (entropy % ((delay - minimum) as u64 + 1)) as i64
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn retry_delays_grow_with_jitter_and_cap() {
        let config = WorkerConfig {
            retry_base: Duration::from_millis(20),
            retry_cap: Duration::from_millis(120),
            ..WorkerConfig::default()
        };
        assert_eq!(retry_ms(&config, 1, 0), 10);
        assert_eq!(retry_ms(&config, 1, 10), 20);
        assert_eq!(retry_ms(&config, 3, 40), 80);
        assert_eq!(retry_ms(&config, i32::MAX, 60), 120);
    }

    #[test]
    fn attempts_complete_retry_or_die() {
        let config = WorkerConfig {
            max_attempts: 3,
            retry_base: Duration::from_millis(20),
            retry_cap: Duration::from_millis(120),
            ..WorkerConfig::default()
        };
        assert_eq!(
            decide(None, 3, &config, 0),
            ("completed", Outcome::Completed, 0)
        );
        assert_eq!(
            decide(Some("handler_retryable"), 1, &config, 10),
            ("pending", Outcome::Retried, 20)
        );
        assert_eq!(
            decide(Some("database_error"), 2, &config, 0),
            ("pending", Outcome::Retried, 20)
        );
        assert_eq!(
            decide(Some("handler_retryable"), 3, &config, 0),
            ("dead", Outcome::Dead, 0)
        );
        assert_eq!(
            decide(Some("handler_permanent"), 1, &config, 0),
            ("dead", Outcome::Dead, 0)
        );
    }

    #[test]
    fn configurations_and_subscriptions_are_validated() {
        assert!(WorkerConfig::default().validate().is_ok());
        for broken in [
            WorkerConfig {
                batch_size: 0,
                ..WorkerConfig::default()
            },
            WorkerConfig {
                max_concurrency: 65,
                ..WorkerConfig::default()
            },
            WorkerConfig {
                max_attempts: 0,
                ..WorkerConfig::default()
            },
        ] {
            assert!(matches!(broken.validate(), Err(ConfigError::Limits)));
        }
        for broken in [
            WorkerConfig {
                poll_interval: Duration::ZERO,
                ..WorkerConfig::default()
            },
            WorkerConfig {
                lease_duration: Duration::from_secs(32 * 24 * 60 * 60),
                ..WorkerConfig::default()
            },
            WorkerConfig {
                retry_base: Duration::from_secs(10),
                retry_cap: Duration::from_secs(1),
                ..WorkerConfig::default()
            },
        ] {
            assert!(matches!(broken.validate(), Err(ConfigError::Intervals)));
        }
        let at = |consumer, event_type, schema_version| Subscription {
            consumer,
            event_type,
            schema_version,
        };
        let routes = Routes::from_subscriptions(
            [
                at("b", "catalog.product.published", 1),
                at("a", "catalog.product.published", 1),
            ]
            .into_iter(),
        )
        .unwrap();
        assert_eq!(routes.consumers, ["b", "a"]);
        assert_eq!(routes.registry.consumers, ["a", "b"]);
        for invalid in [
            at("", "x", 1),
            at(" a", "x", 1),
            at("a", "x", 0),
            at("a", "x", 65536),
        ] {
            assert!(matches!(
                Routes::from_subscriptions([invalid].into_iter()),
                Err(ConfigError::InvalidSubscription)
            ));
        }
        assert!(matches!(
            Routes::from_subscriptions([at("a", "x", 1), at("a", "x", 1)].into_iter()),
            Err(ConfigError::DuplicateSubscription)
        ));
    }
}
