//! Identity and access management: users, authentication, sessions and
//! permission-based authorization for the Vietstar One modular monolith.

pub mod access;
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
mod throttle;
mod tokens;
mod views;

pub use admin::NewUser;
pub use auth::{LoginInput, LoginOutcome};
pub use queries::{CurrentUser, UserFilter};
pub use views::{AssignmentView, AuditView, GrantView, PageOf, RoleView, UserStatus, UserView};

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
use vietstar_application::{ApplicationError, Command, CommandHandler, PendingEvents};
use vietstar_database::{
    AuditRecord, CommandModule, CommandTransaction, Receipt, append_audit, run_command,
};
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
        let receipt = Receipt::new::<C>(
            context,
            key,
            canonical_request,
            self.config.receipt_retention,
        )?;
        self.run(context, command, Some(receipt)).await
    }

    /// Runs the command through the shared pipeline. Emails queued by the
    /// handler are sent only after commit.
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
        let output = run_command(&self.pool, &handlers, context, command, receipt).await?;
        for mail in handlers.mail.into_inner().unwrap_or_default() {
            self.mail.deliver(mail);
        }
        Ok(output)
    }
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

/// Identity changes are synchronous and audited; security-critical effects
/// never wait for outbox delivery. A handler that records an event would
/// lose it, so the command fails in every build.
impl CommandModule for Handlers<'_> {
    const NAME: &'static str = "identity";

    async fn persist_events(
        &self,
        _: &mut CommandTransaction,
        events: &PendingEvents,
    ) -> Result<(), ApplicationError> {
        if events.as_slice().is_empty() {
            return Ok(());
        }
        tracing::error!("identity command recorded outbox events, which are not persisted");
        Err(ApplicationError::Internal)
    }
}

pub(crate) async fn begin(pool: &PgPool) -> Result<Tx<'static>, ApplicationError> {
    pool.begin().await.map_err(database)
}

/// Commits on success and rolls back on failure; see
/// `vietstar_database::settle`.
pub(crate) async fn settle<T>(
    tx: Tx<'_>,
    result: Result<T, ApplicationError>,
) -> Result<T, ApplicationError> {
    vietstar_database::settle(tx, result, "identity").await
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
        &AuditRecord::new(context, actor, action, resource_type, resource_id),
    )
    .await
    .map_err(database)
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
