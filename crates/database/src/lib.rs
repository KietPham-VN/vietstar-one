//! PostgreSQL adapters shared by application composition roots.

use chrono::{DateTime, Utc};
use sqlx::{PgPool, Postgres, Transaction, migrate::Migrator};
use tracing::Instrument;
use uuid::Uuid;
use vietstar_shared_kernel::ExecutionContext;

pub mod command;
pub mod error;
pub mod settings;

pub use command::{CommandModule, CommandTransaction, Receipt, run_command, settle};
pub use error::{application_error, is_unique_violation, sqlstate};

pub static MIGRATOR: Migrator = sqlx::migrate!("./migrations");

#[derive(Debug, thiserror::Error)]
pub enum TransactionError<E> {
    #[error("database transaction failed")]
    Database(#[source] sqlx::Error),
    #[error("transaction operation failed")]
    Operation(#[source] E),
}

/// Opens a read-only REPEATABLE READ transaction: an authorization check
/// and the read it guards see one snapshot, so a permission revoked in
/// between cannot let the read through. Commit (or drop) it when done.
pub async fn read_snapshot(pool: &PgPool) -> Result<Transaction<'static, Postgres>, sqlx::Error> {
    let mut tx = pool.begin().await?;
    sqlx::query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY")
        .execute(tx.as_mut())
        .await?;
    Ok(tx)
}

/// Owns the outer transaction. Every participating adapter must use the
/// supplied transaction or its connection.
pub async fn transaction<T, E>(
    pool: &PgPool,
    operation: impl AsyncFnOnce(&mut Transaction<'static, Postgres>) -> Result<T, E>,
) -> Result<T, TransactionError<E>> {
    async {
        let mut tx = pool.begin().await.map_err(TransactionError::Database)?;
        match operation(&mut tx).await {
            Ok(result) => {
                tx.commit().await.map_err(TransactionError::Database)?;
                tracing::debug!(outcome = "committed");
                Ok(result)
            }
            Err(error) => {
                if let Err(rollback_error) = tx.rollback().await {
                    let sqlstate = rollback_error
                        .as_database_error()
                        .and_then(|database| database.code());
                    tracing::warn!(
                        sqlstate = sqlstate.as_deref(),
                        outcome = "rollback_failed",
                        "database transaction could not confirm rollback"
                    );
                    return Err(TransactionError::Database(rollback_error));
                }
                tracing::debug!(outcome = "rolled_back");
                Err(TransactionError::Operation(error))
            }
        }
    }
    .instrument(tracing::debug_span!("postgres.transaction"))
    .await
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, thiserror::Error)]
pub enum VersionedUpdateError {
    #[error("aggregate version is stale or the aggregate was removed")]
    Stale,
    #[error("versioned update matched more than one aggregate")]
    MultipleRows,
}

/// Checks the result of an aggregate UPDATE using both the aggregate ID and
/// expected version in the WHERE clause. A multi-row update is a repository bug.
pub fn require_updated(rows_affected: u64) -> Result<(), VersionedUpdateError> {
    match rows_affected {
        1 => Ok(()),
        0 => Err(VersionedUpdateError::Stale),
        _ => Err(VersionedUpdateError::MultipleRows),
    }
}

/// An explicit audit record with identifiers and an action label.
pub struct AuditRecord<'a> {
    pub id: Uuid,
    pub request_id: Uuid,
    pub correlation_id: Uuid,
    pub causation_id: Option<Uuid>,
    pub actor_id: Option<Uuid>,
    pub action: &'a str,
    pub resource_type: &'a str,
    pub resource_id: Uuid,
    pub occurred_at: DateTime<Utc>,
}

impl<'a> AuditRecord<'a> {
    /// A record of `action` on a resource, made now for the request in
    /// `context`. The module decides who the actor is.
    pub fn new(
        context: &ExecutionContext,
        actor_id: Option<Uuid>,
        action: &'a str,
        resource_type: &'a str,
        resource_id: Uuid,
    ) -> Self {
        Self {
            id: Uuid::now_v7(),
            request_id: context.request_id.as_uuid(),
            correlation_id: context.correlation_id.as_uuid(),
            causation_id: context.causation_id.map(|id| id.as_uuid()),
            actor_id,
            action,
            resource_type,
            resource_id,
            occurred_at: Utc::now(),
        }
    }
}

/// Appends audit metadata through the caller's transaction.
pub async fn append_audit(
    transaction: &mut Transaction<'_, Postgres>,
    record: &AuditRecord<'_>,
) -> Result<(), sqlx::Error> {
    sqlx::query(
        "INSERT INTO audit_records (
            id, request_id, correlation_id, causation_id, actor_id,
            action, resource_type, resource_id, occurred_at
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)",
    )
    .bind(record.id)
    .bind(record.request_id)
    .bind(record.correlation_id)
    .bind(record.causation_id)
    .bind(record.actor_id)
    .bind(record.action)
    .bind(record.resource_type)
    .bind(record.resource_id)
    .bind(record.occurred_at)
    .execute(transaction.as_mut())
    .await?;
    Ok(())
}
