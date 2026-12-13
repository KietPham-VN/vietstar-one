//! Public equipment catalog: products, their photographs and the contact
//! details shown on the public website.
//!
//! Staff commands run in one PostgreSQL transaction each: policy check with
//! row locks, the business write, an audit record, the idempotency receipt
//! (where offered) and outbox events. Public queries return published
//! products only and need no session.

// Fixed SQL fragments, assembled with `concat!` so every statement is static.
macro_rules! product_select {
    () => {
        "SELECT id, slug, name, brand, model, category, condition, summary, description, \
         specifications, price_vnd, status, published_at, version, created_at, updated_at \
         FROM catalog_products "
    };
}

/// Product list rows with their cover image and image count, sorted by
/// `$sort` descending with the ID as tie-breaker. Parameters: $1 status,
/// $2 category, $3 condition, $4 search patterns (text[]), $5 the most
/// selective pattern, $6/$7 cursor, $8 limit.
///
/// Searching and listing are separate statements, so a cached generic plan
/// for plain listing never hides the trigram index from searches.
macro_rules! summary_list {
    ($sort:literal, search) => {
        summary_list!(
            $sort,
            "p.search_text LIKE catalog_search_normalize($5::text) \
             AND p.search_text LIKE ALL (SELECT catalog_search_normalize(t) FROM unnest($4::text[]) AS t)"
        )
    };
    ($sort:literal, list) => {
        summary_list!($sort, "$4::text[] IS NULL AND $5::text IS NULL")
    };
    ($sort:literal, $search:literal) => {
        concat!(
            "SELECT p.id, p.slug, p.name, p.brand, p.model, p.category, p.condition, p.summary, \
             p.price_vnd, p.status, p.published_at, p.version, p.updated_at, \
             (SELECT count(*) FROM catalog_product_images i WHERE i.product_id = p.id) AS image_count, \
             c.id AS cover_id, c.alt_text AS cover_alt, c.width AS cover_width, c.height AS cover_height \
             FROM catalog_products p \
             LEFT JOIN LATERAL (SELECT id, alt_text, width, height FROM catalog_product_images \
                WHERE product_id = p.id ORDER BY position LIMIT 1) c ON TRUE \
             WHERE ($1::text IS NULL OR p.status = $1) \
               AND ($2::text IS NULL OR p.category = $2) \
               AND ($3::text IS NULL OR p.condition = $3) \
               AND ",
            $search,
            " AND ($6::timestamptz IS NULL OR (",
            $sort,
            ", p.id) < ($6, $7)) ORDER BY ",
            $sort,
            " DESC, p.id DESC LIMIT $8"
        )
    };
}

mod commands;
pub mod domain;
mod maintenance;
pub mod media;
mod queries;
mod views;

pub use commands::*;
pub use maintenance::*;
pub use queries::*;
pub use views::*;

use crate::media::MediaStore;
use serde::{Serialize, de::DeserializeOwned};
use sqlx::{PgPool, Postgres, Transaction};
use std::{num::NonZeroU16, sync::Arc, time::Duration};
use tokio::sync::Semaphore;
use uuid::Uuid;
use vietstar_application::{
    ApplicationError, Command, CommandHandler, PendingEvents, authorize_command, execute_authorized,
};
use vietstar_database::{AuditRecord, append_audit};
use vietstar_idempotency::{Acquisition, Fingerprint, Scope as ReceiptScope, acquire, complete};
use vietstar_identity::{
    domain::{Permission, ResourceScopes},
    policy::{self, Lock},
};
use vietstar_shared_kernel::{
    Actor, AggregateId, AggregateRef, AggregateVersion, EventMetadata, ExecutionContext,
    SystemClock,
};

pub(crate) type Tx<'t> = Transaction<'t, Postgres>;

pub const PRODUCT_AGGREGATE: &str = "catalog.product";

#[derive(Debug, Clone, Copy)]
pub struct CatalogConfig {
    /// How long successful idempotent command results are kept for replay.
    pub receipt_retention: Duration,
    /// Uploads decoded and re-encoded at the same time. Each can hold a few
    /// hundred MiB while it runs; further uploads wait their turn.
    pub image_jobs: usize,
    /// How long an upload waits for a processing slot before it is refused
    /// as busy.
    pub image_queue_wait: Duration,
}

impl Default for CatalogConfig {
    fn default() -> Self {
        Self {
            receipt_retention: Duration::from_secs(24 * 60 * 60),
            image_jobs: 2,
            image_queue_wait: Duration::from_secs(30),
        }
    }
}

#[derive(Clone)]
pub struct Catalog {
    pool: PgPool,
    media: MediaStore,
    config: CatalogConfig,
    image_jobs: Arc<Semaphore>,
}

impl Catalog {
    pub fn new(pool: PgPool, media: MediaStore, config: CatalogConfig) -> Self {
        Self {
            pool,
            media,
            image_jobs: Arc::new(Semaphore::new(config.image_jobs.max(1))),
            config,
        }
    }

    pub fn media(&self) -> &MediaStore {
        &self.media
    }

    async fn execute<C>(
        &self,
        context: &ExecutionContext,
        command: C,
    ) -> Result<C::Output, ApplicationError>
    where
        C: Command,
        for<'t> Handlers: CommandHandler<C, Tx<'t>>,
    {
        self.run(context, command, None).await
    }

    /// A retry with the same key and inputs returns the stored result. The key
    /// is scoped to the caller and command; authorization runs again first.
    async fn execute_idempotent<C>(
        &self,
        context: &ExecutionContext,
        command: C,
        key: &str,
        canonical_request: &[u8],
    ) -> Result<C::Output, ApplicationError>
    where
        C: Command,
        for<'t> Handlers: CommandHandler<C, Tx<'t>>,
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

    async fn run<C>(
        &self,
        context: &ExecutionContext,
        command: C,
        receipt: Option<Receipt<C::Output>>,
    ) -> Result<C::Output, ApplicationError>
    where
        C: Command,
        for<'t> Handlers: CommandHandler<C, Tx<'t>>,
    {
        let handlers = Handlers;
        let mut db_tx = self.pool.begin().await.map_err(database)?;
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
            for event in events.iter() {
                vietstar_outbox::enqueue(tx, event)
                    .await
                    .map_err(database)?;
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
        match result {
            Ok(output) => {
                db_tx.commit().await.map_err(database)?;
                Ok(output)
            }
            Err(error) => {
                if db_tx.rollback().await.is_err() {
                    tracing::warn!("catalog transaction rollback could not be confirmed");
                }
                Err(error)
            }
        }
    }
}

struct Receipt<O> {
    scope: ReceiptScope,
    fingerprint: Fingerprint,
    encode: fn(&O) -> Result<serde_json::Value, ApplicationError>,
    decode: fn(serde_json::Value) -> Result<O, ApplicationError>,
}

/// Command handlers; their state lives in the transaction and context.
pub(crate) struct Handlers;

/// Maps database failures without exposing them. Deadlocks and
/// serialization failures are retryable concurrency conflicts.
pub(crate) fn database(error: sqlx::Error) -> ApplicationError {
    let source = error.as_database_error();
    let sqlstate = source
        .and_then(|source| source.code())
        .map(|code| code.into_owned());
    classify(
        sqlstate.as_deref(),
        source.and_then(|source| source.constraint()),
    )
}

/// Only a duplicate slug is the caller's conflict. Any other unique
/// violation (image keys and positions, audit or outbox rows) is a defect
/// and must not be reported as a duplicate the caller can fix (audit
/// defect D10).
fn classify(sqlstate: Option<&str>, constraint: Option<&str>) -> ApplicationError {
    match (sqlstate, constraint) {
        (Some("40001" | "40P01"), _) => ApplicationError::ConcurrencyConflict,
        (Some("23505"), Some("catalog_products_slug_key")) => ApplicationError::Conflict,
        _ => {
            tracing::warn!(?sqlstate, ?constraint, "catalog database operation failed");
            ApplicationError::Infrastructure
        }
    }
}

pub(crate) fn parse_id(value: &str) -> Result<Uuid, ApplicationError> {
    Uuid::try_parse(value).map_err(|_| ApplicationError::InvalidInput)
}

/// The authenticated staff member; catalog commands are never anonymous.
pub(crate) fn staff(context: &ExecutionContext) -> Result<Uuid, ApplicationError> {
    match context.actor {
        Actor::Principal(id) => Ok(id.as_uuid()),
        Actor::Service(_) => Err(ApplicationError::PermissionDenied),
        Actor::Anonymous => Err(ApplicationError::Unauthenticated),
    }
}

/// Default-deny permission check at global scope. Commands pass
/// `Lock::Shared` so a concurrent revocation cannot interleave with them.
pub(crate) async fn require(
    connection: &mut sqlx::PgConnection,
    context: &ExecutionContext,
    permission: Permission,
    lock: Lock,
) -> Result<(), ApplicationError> {
    policy::require(
        connection,
        context,
        permission,
        &ResourceScopes::GLOBAL_ONLY,
        lock,
    )
    .await
    .map(|_| ())
}

pub(crate) async fn audit(
    tx: &mut Tx<'_>,
    context: &ExecutionContext,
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
            actor_id: staff(context).ok(),
            action,
            resource_type,
            resource_id,
            occurred_at: chrono::Utc::now(),
        },
    )
    .await
    .map_err(database)
}

/// Records a product lifecycle event for the version just written. Payloads
/// carry identifiers only; subscribers read current state from the catalog.
pub(crate) fn record(
    events: &mut PendingEvents,
    context: &ExecutionContext,
    product: Uuid,
    version: i64,
    event_type: &str,
) -> Result<(), ApplicationError> {
    let aggregate = AggregateRef {
        id: AggregateId::try_from(product)?,
        aggregate_type: PRODUCT_AGGREGATE.into(),
        version: AggregateVersion::new(version)?,
    };
    events.record(
        EventMetadata::new(
            aggregate,
            event_type,
            NonZeroU16::MIN,
            context,
            &SystemClock,
        )?,
        &serde_json::json!({ "product_id": product, "version": version }),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_duplicate_slugs_are_conflicts() {
        assert_eq!(
            classify(Some("23505"), Some("catalog_products_slug_key")),
            ApplicationError::Conflict
        );
        for constraint in [
            Some("catalog_product_images_display_key_key"),
            Some("catalog_product_images_position_key"),
            Some("audit_log_pkey"),
            Some("outbox_events_pkey"),
            None,
        ] {
            assert_eq!(
                classify(Some("23505"), constraint),
                ApplicationError::Infrastructure,
                "{constraint:?}"
            );
        }
        assert_eq!(
            classify(Some("40001"), None),
            ApplicationError::ConcurrencyConflict
        );
        assert_eq!(
            classify(Some("40P01"), None),
            ApplicationError::ConcurrencyConflict
        );
        assert_eq!(classify(None, None), ApplicationError::Infrastructure);
    }
}
