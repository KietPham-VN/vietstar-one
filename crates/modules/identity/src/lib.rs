//! Identity and access management: users, authentication, sessions and
//! permission-based authorization for the Vietstar One modular monolith.

mod admin;
mod auth;
pub mod domain;
pub mod mail;
pub mod maintenance;
pub mod password;
pub mod policy;
mod queries;
pub mod secret;
pub mod session;
pub mod throttle;
mod views;

pub use admin::*;
pub use auth::*;
pub use queries::*;
pub use views::*;

use crate::{
    domain::Scope,
    mail::{LinkMail, MailSink},
    password::PasswordHasher,
    policy::database,
    session::SessionConfig,
};
use serde::{Serialize, de::DeserializeOwned};
use sqlx::{PgConnection, PgPool, Postgres, Transaction};
use std::{future::Future, pin::Pin, sync::Arc, sync::Mutex, time::Duration};
use tokio::sync::Semaphore;
use uuid::Uuid;
use vietstar_application::{
    ApplicationError, Command, CommandHandler, PendingEvents, authorize_command, execute_authorized,
};
use vietstar_database::{AuditRecord, append_audit};
use vietstar_idempotency::{Acquisition, Fingerprint, Scope as ReceiptScope, acquire, complete};
use vietstar_shared_kernel::{Actor, ExecutionContext};

pub(crate) type Tx<'t> = Transaction<'t, Postgres>;
pub type BoxFuture<'a, T> = Pin<Box<dyn Future<Output = T> + Send + 'a>>;

/// Confirms that a non-global scope names a real branch, warehouse or resource.
pub trait ScopeRegistry: Send + Sync {
    fn contains<'a>(
        &'a self,
        connection: &'a mut PgConnection,
        scope: &'a Scope,
    ) -> BoxFuture<'a, Result<bool, ApplicationError>>;
}

/// Phase 04 registry: no branch, warehouse or resource registry exists yet,
/// so only the global scope is accepted and arbitrary IDs are rejected.
pub struct GlobalScopeOnly;

impl ScopeRegistry for GlobalScopeOnly {
    fn contains<'a>(
        &'a self,
        _: &'a mut PgConnection,
        scope: &'a Scope,
    ) -> BoxFuture<'a, Result<bool, ApplicationError>> {
        Box::pin(async move { Ok(matches!(scope, Scope::Global)) })
    }
}

#[derive(Debug, Clone, Copy)]
pub struct TokenLifetimes {
    pub password_reset: Duration,
    pub activation: Duration,
}

impl Default for TokenLifetimes {
    fn default() -> Self {
        Self {
            password_reset: Duration::from_secs(30 * 60),
            activation: Duration::from_secs(72 * 60 * 60),
        }
    }
}

#[derive(Debug, Clone, Copy)]
pub struct IdentityConfig {
    pub sessions: SessionConfig,
    pub tokens: TokenLifetimes,
    /// How long successful idempotent command results are kept for replay.
    pub receipt_retention: Duration,
}

impl Default for IdentityConfig {
    fn default() -> Self {
        Self {
            sessions: SessionConfig::default(),
            tokens: TokenLifetimes::default(),
            receipt_retention: Duration::from_secs(24 * 60 * 60),
        }
    }
}

/// Detached identity tasks (failure audits, reset links) that may run at once.
const MAX_BACKGROUND_TASKS: u32 = 64;

/// Runs work off the response path with a fixed bound. Anonymous requests
/// start this work, so when the bound is reached new work is dropped with a
/// warning instead of queueing: memory and connection use stay bounded under
/// a flood, and the caller's response is unchanged.
#[derive(Clone)]
pub(crate) struct Background {
    permits: Arc<Semaphore>,
    limit: u32,
}

impl Background {
    fn new(limit: u32) -> Self {
        Self {
            permits: Arc::new(Semaphore::new(limit as usize)),
            limit,
        }
    }

    /// Spawns `work` when a slot is free and reports whether it was started.
    pub(crate) fn spawn(
        &self,
        task: &'static str,
        work: impl Future<Output = ()> + Send + 'static,
    ) -> bool {
        match self.permits.clone().try_acquire_owned() {
            Ok(permit) => {
                tokio::spawn(async move {
                    work.await;
                    drop(permit);
                });
                true
            }
            Err(_) => {
                tracing::warn!(task, "identity background work dropped: too much in flight");
                false
            }
        }
    }

    /// Waits until every task started so far has finished: each holds a
    /// permit until it ends, so holding all of them means none is running.
    async fn idle(&self) {
        if let Ok(permits) = self.permits.acquire_many(self.limit).await {
            drop(permits);
        }
    }
}

#[derive(Clone)]
pub struct Identity {
    pool: PgPool,
    hasher: Arc<PasswordHasher>,
    config: IdentityConfig,
    mail: Arc<dyn MailSink>,
    scopes: Arc<dyn ScopeRegistry>,
    background: Background,
}

impl Identity {
    /// Waits until detached work already started (failure audits, reset and
    /// activation links) has finished. Lets tests assert that nothing more
    /// was sent without sleeping, and lets shutdown let that work complete.
    pub async fn background_idle(&self) {
        self.background.idle().await;
    }

    pub fn new(
        pool: PgPool,
        hasher: Arc<PasswordHasher>,
        config: IdentityConfig,
        mail: Arc<dyn MailSink>,
        scopes: Arc<dyn ScopeRegistry>,
    ) -> Result<Self, ApplicationError> {
        config.sessions.validate()?;
        Ok(Self {
            pool,
            hasher,
            config,
            mail,
            scopes,
            background: Background::new(MAX_BACKGROUND_TASKS),
        })
    }

    pub fn pool(&self) -> &PgPool {
        &self.pool
    }

    pub fn session_config(&self) -> &SessionConfig {
        &self.config.sessions
    }

    pub(crate) async fn execute<C>(
        &self,
        context: &ExecutionContext,
        command: C,
    ) -> Result<C::Output, ApplicationError>
    where
        C: Command,
        for<'h, 't> Handlers<'h>: CommandHandler<C, Tx<'t>>,
    {
        self.run(context, command, None).await
    }

    /// Like `execute`, but a retry with the same key and inputs returns the
    /// stored result. The key is scoped to the authenticated caller and the
    /// command, and authorization runs again before any replay.
    pub(crate) async fn execute_idempotent<C>(
        &self,
        context: &ExecutionContext,
        command: C,
        key: &str,
        canonical_request: &[u8],
    ) -> Result<C::Output, ApplicationError>
    where
        C: Command,
        for<'h, 't> Handlers<'h>: CommandHandler<C, Tx<'t>>,
        C::Output: Serialize + DeserializeOwned,
    {
        let Actor::Principal(caller) = context.actor else {
            return Err(ApplicationError::Unauthenticated);
        };
        let receipt = Receipt {
            scope: ReceiptScope::new(caller.as_uuid(), C::NAME, key)?,
            fingerprint: Fingerprint::sha256(canonical_request),
            encode: |output| serde_json::to_value(output).map_err(|_| ApplicationError::Internal),
            decode: |value| serde_json::from_value(value).map_err(|_| ApplicationError::Internal),
        };
        self.run(context, command, Some(receipt)).await
    }

    /// One transaction: validation and authorization first, then the receipt
    /// lookup, the handler with its audit records, and the receipt. Emails
    /// queued by the handler are sent only after commit.
    async fn run<C>(
        &self,
        context: &ExecutionContext,
        command: C,
        receipt: Option<Receipt<C::Output>>,
    ) -> Result<C::Output, ApplicationError>
    where
        C: Command,
        for<'h, 't> Handlers<'h>: CommandHandler<C, Tx<'t>>,
    {
        let handlers = Handlers {
            identity: self,
            mail: Mutex::new(Vec::new()),
        };
        let mut db_tx = begin(&self.pool).await?;
        let result: Result<C::Output, ApplicationError> = async {
            let tx = &mut db_tx;
            let mut authorized = authorize_command(&handlers, command, context, tx).await?;
            if let Some(receipt) = &receipt
                && let Acquisition::Replay(stored) = acquire(
                    authorized.transaction_mut(),
                    &receipt.scope,
                    &receipt.fingerprint,
                )
                .await?
            {
                return (receipt.decode)(stored);
            }
            let mut events = PendingEvents::default();
            let output = execute_authorized(authorized, &mut events).await?;
            // Identity changes are synchronous and audited; security-critical
            // effects never wait for outbox delivery. A handler that records an
            // event would lose it here, so the command fails in every build.
            if !events.as_slice().is_empty() {
                tracing::error!("identity command recorded outbox events, which are not persisted");
                return Err(ApplicationError::Internal);
            }
            if let Some(receipt) = &receipt {
                let response = (receipt.encode)(&output)?;
                complete(
                    tx,
                    &receipt.scope,
                    &receipt.fingerprint,
                    &response,
                    self.config.receipt_retention,
                )
                .await?;
            }
            Ok(output)
        }
        .await;
        let output = settle(db_tx, result).await?;
        for mail in handlers.mail.into_inner().unwrap_or_default() {
            self.mail.deliver(mail);
        }
        Ok(output)
    }
}

struct Receipt<O> {
    scope: ReceiptScope,
    fingerprint: Fingerprint,
    encode: fn(&O) -> Result<serde_json::Value, ApplicationError>,
    decode: fn(serde_json::Value) -> Result<O, ApplicationError>,
}

/// Command handlers. Mail queued here is delivered only after commit.
pub(crate) struct Handlers<'a> {
    identity: &'a Identity,
    mail: Mutex<Vec<LinkMail>>,
}

impl Handlers<'_> {
    fn queue_mail(&self, mail: LinkMail) {
        if let Ok(mut pending) = self.mail.lock() {
            pending.push(mail);
        }
    }
}

pub(crate) async fn begin(pool: &PgPool) -> Result<Tx<'static>, ApplicationError> {
    pool.begin().await.map_err(database)
}

/// Commits on success and rolls back on failure. A failed rollback is logged;
/// the connection is then discarded, which also ends the transaction.
pub(crate) async fn settle<T>(
    tx: Tx<'_>,
    result: Result<T, ApplicationError>,
) -> Result<T, ApplicationError> {
    match result {
        Ok(value) => {
            tx.commit().await.map_err(database)?;
            Ok(value)
        }
        Err(error) => {
            if tx.rollback().await.is_err() {
                tracing::warn!("identity transaction rollback could not be confirmed");
            }
            Err(error)
        }
    }
}

pub(crate) fn actor_id(context: &ExecutionContext) -> Option<Uuid> {
    match context.actor {
        Actor::Principal(id) | Actor::Service(id) => Some(id.as_uuid()),
        Actor::Anonymous => None,
    }
}

/// Appends a security audit record in the caller's transaction. Records carry
/// identifiers and action labels only, never secrets or request bodies.
impl Identity {
    /// Records an audit entry off the response path, so its cost does not
    /// reveal anything, such as whether an account exists, to the caller.
    pub(crate) fn audit_detached(
        &self,
        context: ExecutionContext,
        action: &'static str,
        resource_type: &'static str,
        resource_id: Uuid,
    ) {
        let pool = self.pool.clone();
        self.background.spawn("audit record", async move {
            let result = async {
                let mut tx = begin(&pool).await?;
                audit(&mut tx, &context, None, action, resource_type, resource_id).await?;
                tx.commit().await.map_err(policy::database)
            }
            .await;
            if let Err(error) = result {
                tracing::error!(?error, action, "audit record could not be written");
            }
        });
    }
}

pub(crate) async fn audit(
    tx: &mut Tx<'_>,
    context: &ExecutionContext,
    actor: Option<Uuid>,
    action: &str,
    resource_type: &str,
    resource_id: Uuid,
) -> Result<(), ApplicationError> {
    append_audit(
        tx,
        &AuditRecord {
            id: Uuid::now_v7(),
            request_id: context.request_id.as_uuid(),
            correlation_id: context.correlation_id.as_uuid(),
            causation_id: context.causation_id.map(|id| id.as_uuid()),
            actor_id: actor,
            action,
            resource_type,
            resource_id,
            occurred_at: chrono::Utc::now(),
        },
    )
    .await
    .map_err(database)
}

/// True for PostgreSQL unique violations.
pub(crate) fn is_unique_violation(error: &sqlx::Error) -> bool {
    error
        .as_database_error()
        .and_then(|source| source.code())
        .is_some_and(|code| code == "23505")
}

#[cfg(test)]
mod tests {
    use super::Background;
    use tokio::sync::oneshot;

    #[tokio::test]
    async fn idle_waits_for_work_already_started() {
        let background = Background::new(2);
        let (release, wait) = oneshot::channel::<()>();
        let finished = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
        let flag = finished.clone();
        assert!(background.spawn("slow", async move {
            let _ = wait.await;
            flag.store(true, std::sync::atomic::Ordering::SeqCst);
        }));
        let idle = tokio::spawn({
            let background = background.clone();
            async move { background.idle().await }
        });
        tokio::task::yield_now().await;
        assert!(!idle.is_finished(), "idle returned while work was running");
        release.send(()).unwrap();
        idle.await.unwrap();
        assert!(finished.load(std::sync::atomic::Ordering::SeqCst));
        // Idle releases its permits again.
        assert!(background.spawn("next", async {}));
    }

    #[tokio::test]
    async fn background_work_is_dropped_rather_than_queued_when_full() {
        let background = Background::new(1);
        let (release, wait) = oneshot::channel::<()>();
        let (finished, done) = oneshot::channel::<()>();
        assert!(background.spawn("first", async move {
            let _ = wait.await;
            let _ = finished.send(());
        }));
        let (dropped, never) = oneshot::channel::<()>();
        assert!(!background.spawn("second", async move {
            let _ = dropped.send(());
        }));
        assert!(never.await.is_err(), "dropped work never runs");
        release.send(()).unwrap();
        done.await.unwrap();
        // The permit is returned only after the task completes; wait for it.
        drop(background.permits.acquire().await.unwrap());
        assert!(background.spawn("third", async {}));
    }
}
