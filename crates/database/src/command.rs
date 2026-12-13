//! The command pipeline modules share. One transaction holds validation and
//! authorization, the receipt lookup, the handler with its audit records,
//! the module's event step and the receipt, and commits only when all of
//! them succeeded.

use crate::error::application_error;
use serde::{Serialize, de::DeserializeOwned};
use sqlx::{PgPool, Postgres, Transaction};
use std::{future::Future, time::Duration};
use vietstar_application::{
    ApplicationError, Command, CommandHandler, PendingEvents, authorize_command, execute_authorized,
};
use vietstar_idempotency::{Acquisition, Fingerprint, Scope, acquire, complete};
use vietstar_shared_kernel::{Actor, ExecutionContext};

/// The transaction a command runs in.
pub type CommandTransaction = Transaction<'static, Postgres>;

/// A module's part of the pipeline: its name in logs and what happens to
/// the events its handlers record.
pub trait CommandModule: Sync {
    const NAME: &'static str;

    /// Runs in the command's transaction after the handler and before the
    /// receipt: persist the events (to the outbox, say) or refuse them.
    fn persist_events(
        &self,
        transaction: &mut CommandTransaction,
        events: &PendingEvents,
    ) -> impl Future<Output = Result<(), ApplicationError>> + Send;
}

/// Stores an idempotent command's result, so a retry gets it back.
pub struct Receipt<O> {
    scope: Scope,
    fingerprint: Fingerprint,
    retention: Duration,
    encode: fn(&O) -> Result<serde_json::Value, ApplicationError>,
    decode: fn(serde_json::Value) -> Result<O, ApplicationError>,
}

impl<O: Serialize + DeserializeOwned> Receipt<O> {
    /// A retry with the same key and inputs returns the stored result. The
    /// key is scoped to the signed-in caller and the command, and
    /// authorization runs again before any replay. `canonical_request` must
    /// cover every input that affects the result.
    pub fn new<C: Command<Output = O>>(
        context: &ExecutionContext,
        key: &str,
        canonical_request: &[u8],
        retention: Duration,
    ) -> Result<Self, ApplicationError> {
        let Actor::Principal(caller) = context.actor else {
            return Err(ApplicationError::Unauthenticated);
        };
        Ok(Self {
            scope: Scope::new(caller.as_uuid(), C::NAME, key)?,
            fingerprint: Fingerprint::sha256(canonical_request),
            retention,
            encode: |output| serde_json::to_value(output).map_err(|_| ApplicationError::Internal),
            decode: |value| serde_json::from_value(value).map_err(|_| ApplicationError::Internal),
        })
    }
}

/// Runs `command` in one transaction: validation and authorization first
/// (again on every replay), then the receipt lookup, the handler, the
/// module's event step and the receipt. Anything that fails rolls all of
/// it back.
pub async fn run_command<M, C>(
    pool: &PgPool,
    module: &M,
    context: &ExecutionContext,
    command: C,
    receipt: Option<Receipt<C::Output>>,
) -> Result<C::Output, ApplicationError>
where
    M: CommandModule + CommandHandler<C, CommandTransaction>,
    C: Command,
{
    let mut transaction = pool
        .begin()
        .await
        .map_err(|error| application_error(&error, M::NAME))?;
    let result = execute(module, context, command, receipt.as_ref(), &mut transaction).await;
    settle(transaction, result, M::NAME).await
}

async fn execute<M, C>(
    module: &M,
    context: &ExecutionContext,
    command: C,
    receipt: Option<&Receipt<C::Output>>,
    transaction: &mut CommandTransaction,
) -> Result<C::Output, ApplicationError>
where
    M: CommandModule + CommandHandler<C, CommandTransaction>,
    C: Command,
{
    let mut authorized = authorize_command(module, command, context, transaction).await?;
    if let Some(receipt) = receipt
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
    module.persist_events(transaction, &events).await?;
    if let Some(receipt) = receipt {
        let response = (receipt.encode)(&output)?;
        complete(
            transaction,
            &receipt.scope,
            &receipt.fingerprint,
            &response,
            receipt.retention,
        )
        .await?;
    }
    Ok(output)
}

/// Commits on success and rolls back on failure. A failed rollback is
/// logged and the original error returned; the connection is then
/// discarded, which also ends the transaction.
pub async fn settle<T>(
    transaction: Transaction<'_, Postgres>,
    result: Result<T, ApplicationError>,
    module: &'static str,
) -> Result<T, ApplicationError> {
    match result {
        Ok(value) => {
            transaction
                .commit()
                .await
                .map_err(|error| application_error(&error, module))?;
            Ok(value)
        }
        Err(error) => {
            if transaction.rollback().await.is_err() {
                tracing::warn!(module, "transaction rollback could not be confirmed");
            }
            Err(error)
        }
    }
}
