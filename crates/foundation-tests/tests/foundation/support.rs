use serde_json::json;
use sqlx::{PgPool, Postgres, Transaction};
use std::{
    num::NonZeroU16,
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
};
use tokio::sync::Notify;
use vietstar_application::{
    ApplicationError, Command, CommandHandler, PendingEvents, Query, QueryHandler,
    authorize_command, execute_authorized, execute_query,
};
use vietstar_database::{
    AuditRecord, CommandModule, CommandTransaction, Receipt, TransactionError,
    VersionedUpdateError, append_audit, require_updated, run_command, transaction,
};
use vietstar_idempotency::{Acquisition, Fingerprint, Scope, acquire, complete};
use vietstar_outbox::{ClaimedEvent, Consumer, DeliveryTx, HandlerError, Subscription, enqueue};
use vietstar_shared_kernel::{
    Actor, AggregateId, AggregateRef, AggregateVersion, CorrelationId, EventMetadata,
    ExecutionContext, PrincipalId, RequestId, SystemClock,
};

pub const EVENT_TYPE: &str = "fixture.incremented";
pub type TestResult<T = ()> = Result<T, Box<dyn std::error::Error + Send + Sync>>;
type WriteTransaction = Transaction<'static, Postgres>;

pub fn context() -> ExecutionContext {
    ExecutionContext::new(
        RequestId::generate(),
        CorrelationId::generate(),
        None,
        Actor::Principal(PrincipalId::generate()),
    )
}

pub async fn prepare(pool: &PgPool) -> sqlx::Result<()> {
    sqlx::raw_sql(
        "CREATE TABLE fixture_aggregate (
            id uuid PRIMARY KEY, amount bigint NOT NULL, version bigint NOT NULL
        );
        CREATE TABLE fixture_projection (
            consumer text NOT NULL, id uuid NOT NULL, amount bigint NOT NULL,
            deliveries bigint NOT NULL, last_version bigint NOT NULL,
            PRIMARY KEY (consumer, id)
        );
        CREATE INDEX fixture_projection_list
            ON fixture_projection (consumer, amount, id);",
    )
    .execute(pool)
    .await?;
    Ok(())
}

pub async fn create(pool: &PgPool) -> sqlx::Result<AggregateId> {
    let id = AggregateId::generate();
    sqlx::query("INSERT INTO fixture_aggregate (id, amount, version) VALUES ($1, 0, 0)")
        .bind(id.as_uuid())
        .execute(pool)
        .await?;
    Ok(id)
}

#[derive(Clone, Copy)]
pub struct Increment {
    id: AggregateId,
    expected: AggregateVersion,
    delta: i64,
}

impl Increment {
    pub fn new(id: AggregateId, expected: i64, delta: i64) -> Self {
        Self {
            id,
            expected: AggregateVersion::new(expected).unwrap(),
            delta,
        }
    }
}

impl Command for Increment {
    type Output = i64;
    const NAME: &'static str = "fixture.increment";

    fn validate(&self) -> Result<(), ApplicationError> {
        if self.delta <= 0 {
            return Err(ApplicationError::InvalidInput);
        }
        Ok(())
    }
}

struct WriteFixture;

impl CommandHandler<Increment, WriteTransaction> for WriteFixture {
    async fn authorize(
        &self,
        _: &Increment,
        context: &ExecutionContext,
        _: &mut WriteTransaction,
    ) -> Result<(), ApplicationError> {
        match context.actor {
            Actor::Principal(_) => Ok(()),
            Actor::Anonymous => Err(ApplicationError::Unauthenticated),
            Actor::Service(_) => Err(ApplicationError::PermissionDenied),
        }
    }

    async fn handle(
        &self,
        command: Increment,
        context: &ExecutionContext,
        tx: &mut WriteTransaction,
        events: &mut PendingEvents,
    ) -> Result<i64, ApplicationError> {
        let next = command.expected.next()?;
        let write = sqlx::query(
            "UPDATE fixture_aggregate
             SET version = $2, amount = amount + $3
             WHERE id = $1 AND version = $4",
        )
        .bind(command.id.as_uuid())
        .bind(next.get())
        .bind(command.delta)
        .bind(command.expected.get())
        .execute(tx.as_mut())
        .await
        .map_err(|_| ApplicationError::Infrastructure)?;
        require_updated(write.rows_affected()).map_err(|error| match error {
            VersionedUpdateError::Stale => ApplicationError::ConcurrencyConflict,
            VersionedUpdateError::MultipleRows => ApplicationError::Internal,
        })?;
        let metadata = EventMetadata::new(
            AggregateRef {
                id: command.id,
                aggregate_type: "fixture".into(),
                version: next,
            },
            EVENT_TYPE,
            NonZeroU16::MIN,
            context,
            &SystemClock,
        )?;
        events.record(metadata, &json!({"delta": command.delta}))?;
        Ok(next.get())
    }
}

/// The fixture as a module of the shared command pipeline. Events go to the
/// outbox unless `refuse_events` makes the event step fail.
struct PipelineFixture {
    refuse_events: bool,
}

impl CommandHandler<Increment, WriteTransaction> for PipelineFixture {
    async fn authorize(
        &self,
        command: &Increment,
        context: &ExecutionContext,
        tx: &mut WriteTransaction,
    ) -> Result<(), ApplicationError> {
        WriteFixture.authorize(command, context, tx).await
    }

    async fn handle(
        &self,
        command: Increment,
        context: &ExecutionContext,
        tx: &mut WriteTransaction,
        events: &mut PendingEvents,
    ) -> Result<i64, ApplicationError> {
        WriteFixture.handle(command, context, tx, events).await
    }
}

impl CommandModule for PipelineFixture {
    const NAME: &'static str = "fixture";

    async fn persist_events(
        &self,
        tx: &mut CommandTransaction,
        events: &PendingEvents,
    ) -> Result<(), ApplicationError> {
        if self.refuse_events {
            return Err(ApplicationError::FailedPrecondition);
        }
        for event in events.iter() {
            enqueue(tx, event)
                .await
                .map_err(|_| ApplicationError::Infrastructure)?;
        }
        Ok(())
    }
}

/// Runs `command` through `vietstar_database::run_command`, idempotently
/// when `key` is given.
pub async fn run_pipeline(
    pool: &PgPool,
    request: &ExecutionContext,
    command: Increment,
    key: Option<&str>,
    refuse_events: bool,
) -> Result<i64, ApplicationError> {
    let receipt = key
        .map(|key| {
            Receipt::new::<Increment>(
                request,
                key,
                &command.id.as_uuid().into_bytes(),
                std::time::Duration::from_secs(3600),
            )
        })
        .transpose()?;
    let module = PipelineFixture { refuse_events };
    run_command(pool, &module, request, command, receipt).await
}

pub async fn submit(
    pool: &PgPool,
    request: &ExecutionContext,
    command: Increment,
    key: &str,
    force_rollback: bool,
) -> TestResult<i64> {
    transaction(pool, async |tx| {
        let mut authorized = authorize_command(&WriteFixture, command, request, tx).await?;
        let Actor::Principal(principal) = request.actor else {
            return Err(ApplicationError::Unauthenticated.into());
        };
        let scope = Scope::new(principal.as_uuid(), Increment::NAME, key)?;
        let fingerprint = Fingerprint::sha256(
            &[
                command.id.as_uuid().as_bytes().as_slice(),
                &command.expected.get().to_be_bytes(),
                &command.delta.to_be_bytes(),
            ]
            .concat(),
        );
        match acquire(authorized.transaction_mut(), &scope, &fingerprint).await? {
            Acquisition::Replay(value) => {
                return value
                    .as_i64()
                    .ok_or_else(|| ApplicationError::Internal.into());
            }
            Acquisition::Acquired => {}
        }
        let mut events = PendingEvents::default();
        let result = execute_authorized(authorized, &mut events).await?;
        for event in events.iter() {
            enqueue(tx, event).await?;
        }
        append_audit(
            tx,
            &AuditRecord::new(
                request,
                Some(principal.as_uuid()),
                Increment::NAME,
                "fixture",
                command.id.as_uuid(),
            ),
        )
        .await?;
        complete(
            tx,
            &scope,
            &fingerprint,
            &json!(result),
            std::time::Duration::from_secs(3600),
        )
        .await?;
        if force_rollback {
            return Err(ApplicationError::FailedPrecondition.into());
        }
        Ok(result)
    })
    .await
    .map_err(|error| match error {
        TransactionError::Database(error) => {
            Box::new(error) as Box<dyn std::error::Error + Send + Sync>
        }
        TransactionError::Operation(error) => error,
    })
}

struct ReadProjection {
    consumer: &'static str,
    id: AggregateId,
}

impl Query for ReadProjection {
    type Output = Option<(i64, i64)>;
    const NAME: &'static str = "fixture.projection";

    fn validate(&self) -> Result<(), ApplicationError> {
        Ok(())
    }
}

struct ReadFixture<'a>(&'a PgPool);

impl QueryHandler<ReadProjection> for ReadFixture<'_> {
    type Scope = &'static str;

    async fn scope(
        &self,
        query: &ReadProjection,
        context: &ExecutionContext,
    ) -> Result<Self::Scope, ApplicationError> {
        if !matches!(context.actor, Actor::Principal(_)) {
            return Err(ApplicationError::PermissionDenied);
        }
        Ok(query.consumer)
    }

    async fn handle(
        &self,
        query: ReadProjection,
        scope: Self::Scope,
    ) -> Result<<ReadProjection as Query>::Output, ApplicationError> {
        sqlx::query_as(
            "SELECT amount, deliveries FROM fixture_projection WHERE consumer = $1 AND id = $2",
        )
        .bind(scope)
        .bind(query.id.as_uuid())
        .fetch_optional(self.0)
        .await
        .map_err(|_| ApplicationError::Infrastructure)
    }
}

pub async fn projection(
    pool: &PgPool,
    request: &ExecutionContext,
    consumer: &'static str,
    id: AggregateId,
) -> TestResult<Option<(i64, i64)>> {
    Ok(execute_query(&ReadFixture(pool), ReadProjection { consumer, id }, request).await?)
}

#[derive(Clone)]
pub enum Fault {
    None,
    FailOnce(Arc<AtomicBool>),
    RejectOnce(Arc<AtomicBool>),
    /// API misuse: the consumer tries to commit the delivery transaction itself,
    /// ignores the refusal and reports success.
    CommitsItself,
    /// A statement that outlives the claim's lease.
    Stalls,
    Pause {
        entered: Arc<Notify>,
        release: Arc<Notify>,
    },
}

#[derive(Clone)]
pub struct ProjectionConsumer {
    pub name: &'static str,
    pub fault: Fault,
}

impl ProjectionConsumer {
    pub fn new(name: &'static str) -> Self {
        Self {
            name,
            fault: Fault::None,
        }
    }
}

impl Consumer for ProjectionConsumer {
    fn subscription(&self) -> Subscription<'_> {
        Subscription {
            consumer: self.name,
            event_type: EVENT_TYPE,
            schema_version: 1,
        }
    }

    async fn handle<'a>(
        &'a self,
        event: &'a ClaimedEvent,
        transaction: &'a mut DeliveryTx,
    ) -> Result<(), HandlerError> {
        let delta = event.payload["delta"]
            .as_i64()
            .ok_or(HandlerError::Permanent)?;
        let (name, aggregate, version) = (self.name, event.aggregate_id, event.aggregate_version);
        let write = transaction.execute(
            "INSERT INTO fixture_projection (consumer, id, amount, deliveries, last_version)
             SELECT $1, $2, $3, 1, $4
             WHERE $4 = 1 OR EXISTS (SELECT 1 FROM fixture_projection WHERE consumer = $1 AND id = $2)
             ON CONFLICT (consumer, id) DO UPDATE
             SET amount = fixture_projection.amount + EXCLUDED.amount,
                 deliveries = fixture_projection.deliveries + 1,
                 last_version = EXCLUDED.last_version
             WHERE fixture_projection.last_version + 1 = EXCLUDED.last_version",
            move |query| query.bind(name).bind(aggregate).bind(delta).bind(version),
        )
        .await
        .map_err(HandlerError::Database)?;
        if write.rows_affected() != 1 {
            return Err(HandlerError::Permanent);
        }
        match &self.fault {
            Fault::None => {}
            Fault::FailOnce(first) if first.swap(false, Ordering::SeqCst) => {
                return Err(HandlerError::Retryable);
            }
            Fault::FailOnce(_) => {}
            Fault::RejectOnce(first) if first.swap(false, Ordering::SeqCst) => {
                return Err(HandlerError::Permanent);
            }
            Fault::RejectOnce(_) => {}
            Fault::CommitsItself => {
                let refused = transaction.execute("COMMIT", |query| query).await;
                assert!(refused.is_err());
            }
            Fault::Stalls => {
                transaction
                    .execute("SELECT pg_sleep(60)", |query| query)
                    .await
                    .map_err(HandlerError::Database)?;
            }
            Fault::Pause { entered, release } => {
                entered.notify_one();
                release.notified().await;
            }
        }
        Ok(())
    }
}

pub async fn outbox_state(
    pool: &PgPool,
    id: AggregateId,
    version: i64,
) -> sqlx::Result<(String, i32)> {
    sqlx::query_as("SELECT state, attempt_count FROM outbox_events WHERE aggregate_id = $1 AND aggregate_version = $2")
        .bind(id.as_uuid()).bind(version).fetch_one(pool).await
}

/// Append an event type no worker subscribes to, as a module might for future consumers.
pub async fn enqueue_unsubscribed(
    pool: &PgPool,
    id: AggregateId,
    version: i64,
) -> sqlx::Result<uuid::Uuid> {
    let event_id = uuid::Uuid::now_v7();
    sqlx::query(
        "INSERT INTO outbox_events (
            event_id, aggregate_id, aggregate_type, aggregate_version, event_type,
            schema_version, payload, correlation_id, created_at
         ) VALUES ($1, $2, 'fixture', $3, 'fixture.noted', 1, '{}', $4, clock_timestamp())",
    )
    .bind(event_id)
    .bind(id.as_uuid())
    .bind(version)
    .bind(uuid::Uuid::now_v7())
    .execute(pool)
    .await?;
    Ok(event_id)
}

pub async fn make_due(pool: &PgPool, id: AggregateId) -> sqlx::Result<()> {
    sqlx::query("UPDATE outbox_events SET next_attempt_at = clock_timestamp() WHERE aggregate_id = $1 AND state = 'pending'")
        .bind(id.as_uuid()).execute(pool).await?;
    Ok(())
}

pub async fn expire_lease(pool: &PgPool, id: AggregateId) -> sqlx::Result<()> {
    let updated = sqlx::query(
        "UPDATE outbox_events SET lease_expires_at = clock_timestamp() - interval '1 second'
         WHERE aggregate_id = $1 AND state = 'processing'",
    )
    .bind(id.as_uuid())
    .execute(pool)
    .await?;
    assert_eq!(updated.rows_affected(), 1);
    Ok(())
}

pub async fn projection_page(
    pool: &PgPool,
    request: &ExecutionContext,
    consumer: &'static str,
    minimum: i64,
    sort: vietstar_application::SortDirection,
    after: Option<String>,
) -> TestResult<vietstar_application::Page<(i64, uuid::Uuid), String>> {
    use vietstar_application::{KeysetCursor, Page, PageSize, SortDirection};

    struct List {
        consumer: &'static str,
        minimum: i64,
        sort: SortDirection,
        after: Option<String>,
    }

    impl Query for List {
        type Output = Page<(i64, uuid::Uuid), String>;
        const NAME: &'static str = "fixture.projection-list";

        fn validate(&self) -> Result<(), ApplicationError> {
            if self.minimum < 0 {
                return Err(ApplicationError::InvalidInput);
            }
            Ok(())
        }
    }

    impl QueryHandler<List> for ReadFixture<'_> {
        type Scope = &'static str;

        async fn scope(
            &self,
            query: &List,
            context: &ExecutionContext,
        ) -> Result<Self::Scope, ApplicationError> {
            if !matches!(context.actor, Actor::Principal(_)) {
                return Err(ApplicationError::PermissionDenied);
            }
            Ok(query.consumer)
        }

        async fn handle(
            &self,
            query: List,
            scope: Self::Scope,
        ) -> Result<<List as Query>::Output, ApplicationError> {
            let size = PageSize::new(1, 10)?;
            let cursor_scope = format!("fixture:{scope}:{}:{:?}", query.minimum, query.sort);
            let cursor: Option<KeysetCursor<i64, uuid::Uuid>> = query
                .after
                .as_deref()
                .map(|token| KeysetCursor::decode(token, &cursor_scope))
                .transpose()?;
            let (amount, id) = cursor.map_or((None, None), |cursor| {
                (Some(cursor.sort_key), Some(cursor.tie_breaker))
            });
            let statement = match query.sort {
                SortDirection::Ascending => {
                    "SELECT amount, id FROM fixture_projection WHERE consumer = $1 AND amount >= $2
                     AND ($3::bigint IS NULL OR (amount, id) > ($3, $4))
                     ORDER BY amount ASC, id ASC LIMIT $5"
                }
                SortDirection::Descending => {
                    "SELECT amount, id FROM fixture_projection WHERE consumer = $1 AND amount >= $2
                     AND ($3::bigint IS NULL OR (amount, id) < ($3, $4))
                     ORDER BY amount DESC, id DESC LIMIT $5"
                }
            };
            let mut rows: Vec<(i64, uuid::Uuid)> = sqlx::query_as(statement)
                .bind(scope)
                .bind(query.minimum)
                .bind(amount)
                .bind(id)
                .bind(size.fetch_limit())
                .fetch_all(self.0)
                .await
                .map_err(|_| ApplicationError::Infrastructure)?;
            let has_more = rows.len() > size.get() as usize;
            rows.truncate(size.get() as usize);
            let next_cursor = rows
                .last()
                .filter(|_| has_more)
                .map(|(sort_key, tie_breaker)| {
                    KeysetCursor {
                        sort_key: *sort_key,
                        tie_breaker: *tie_breaker,
                    }
                    .encode(&cursor_scope)
                })
                .transpose()?;
            Ok(Page { rows, next_cursor })
        }
    }
    Ok(execute_query(
        &ReadFixture(pool),
        List {
            consumer,
            minimum,
            sort,
            after,
        },
        request,
    )
    .await?)
}
