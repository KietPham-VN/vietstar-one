use crate::{ApplicationError, PendingEvents};
use std::future::Future;
use tracing::Instrument;
use vietstar_shared_kernel::ExecutionContext;

/// Implements [`Command`] for a command whose fields are already validated
/// value objects, so `validate` has nothing left to check:
/// `command!(CreateRole, RoleView, "identity.role.create");`
#[macro_export]
macro_rules! command {
    ($ty:ty, $output:ty, $name:literal) => {
        impl $crate::Command for $ty {
            type Output = $output;
            const NAME: &'static str = $name;

            fn validate(&self) -> ::core::result::Result<(), $crate::ApplicationError> {
                Ok(())
            }
        }
    };
}

pub trait Command: Send + Sync {
    type Output: Send;
    const NAME: &'static str;

    fn validate(&self) -> Result<(), ApplicationError>;
}

/// The caller owns the transaction and commits only after business writes,
/// collected events, required audit data and any idempotency result are stored.
pub trait CommandHandler<C: Command, Tx: Send>: Sync {
    fn authorize(
        &self,
        command: &C,
        context: &ExecutionContext,
        transaction: &mut Tx,
    ) -> impl Future<Output = Result<(), ApplicationError>> + Send;

    fn handle(
        &self,
        command: C,
        context: &ExecutionContext,
        transaction: &mut Tx,
        events: &mut PendingEvents,
    ) -> impl Future<Output = Result<C::Output, ApplicationError>> + Send;
}

/// A validated command bound to the authorized execution context and transaction.
/// Consume it to execute, or end the transaction after a valid idempotency replay.
pub struct AuthorizedCommand<'a, H, C, Tx> {
    handler: &'a H,
    command: C,
    context: &'a ExecutionContext,
    transaction: &'a mut Tx,
}

impl<H, C, Tx> AuthorizedCommand<'_, H, C, Tx> {
    /// Borrow the same transaction to reserve or read an idempotency record.
    pub fn transaction_mut(&mut self) -> &mut Tx {
        self.transaction
    }
}

/// This step must run even on replays so policy still applies to cached results.
pub async fn authorize_command<'a, H, C, Tx>(
    handler: &'a H,
    command: C,
    context: &'a ExecutionContext,
    transaction: &'a mut Tx,
) -> Result<AuthorizedCommand<'a, H, C, Tx>, ApplicationError>
where
    H: CommandHandler<C, Tx>,
    C: Command,
    Tx: Send,
{
    async {
        let decision = async {
            command.validate()?;
            handler.authorize(&command, context, transaction).await
        }
        .await;
        if let Err(error) = decision {
            tracing::debug!(error_code = error.code(), "command rejected");
        }
        decision?;
        Ok(AuthorizedCommand {
            handler,
            command,
            context,
            transaction,
        })
    }
    .instrument(vietstar_observability::command_span(C::NAME, context))
    .await
}

pub async fn execute_authorized<H, C, Tx>(
    authorized: AuthorizedCommand<'_, H, C, Tx>,
    events: &mut PendingEvents,
) -> Result<C::Output, ApplicationError>
where
    H: CommandHandler<C, Tx>,
    C: Command,
    Tx: Send,
{
    let AuthorizedCommand {
        handler,
        command,
        context,
        transaction,
    } = authorized;
    async {
        let mut pending = PendingEvents::default();
        let result = handler
            .handle(command, context, transaction, &mut pending)
            .await;
        match &result {
            Ok(_) => {
                tracing::debug!(event_count = pending.as_slice().len(), "command handled");
                events.append(pending);
            }
            Err(error) => tracing::debug!(error_code = error.code(), "command failed"),
        }
        result
    }
    .instrument(vietstar_observability::command_span(C::NAME, context))
    .await
}

pub async fn execute_command<H, C, Tx>(
    handler: &H,
    command: C,
    context: &ExecutionContext,
    transaction: &mut Tx,
    events: &mut PendingEvents,
) -> Result<C::Output, ApplicationError>
where
    H: CommandHandler<C, Tx>,
    C: Command,
    Tx: Send,
{
    let authorized = authorize_command(handler, command, context, transaction).await?;
    execute_authorized(authorized, events).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::num::NonZeroU16;
    use vietstar_shared_kernel::{
        Actor, AggregateId, AggregateRef, AggregateVersion, CorrelationId, EventMetadata,
        PrincipalId, RequestId, SystemClock,
    };

    struct Increment {
        valid: bool,
        fail: bool,
    }

    impl Command for Increment {
        type Output = usize;
        const NAME: &'static str = "fixture.increment";

        fn validate(&self) -> Result<(), ApplicationError> {
            self.valid
                .then_some(())
                .ok_or(ApplicationError::InvalidInput)
        }
    }

    struct Handler;

    impl CommandHandler<Increment, usize> for Handler {
        async fn authorize(
            &self,
            _: &Increment,
            context: &ExecutionContext,
            _: &mut usize,
        ) -> Result<(), ApplicationError> {
            match context.actor {
                Actor::Anonymous => Err(ApplicationError::PermissionDenied),
                _ => Ok(()),
            }
        }

        async fn handle(
            &self,
            command: Increment,
            context: &ExecutionContext,
            writes: &mut usize,
            events: &mut PendingEvents,
        ) -> Result<usize, ApplicationError> {
            let aggregate = AggregateRef {
                id: AggregateId::generate(),
                aggregate_type: "fixture".into(),
                version: AggregateVersion::new(1)?,
            };
            events.record(
                EventMetadata::new(
                    aggregate,
                    "fixture.incremented",
                    NonZeroU16::MIN,
                    context,
                    &SystemClock,
                )?,
                &serde_json::json!({"count": *writes + 1}),
            )?;
            if command.fail {
                return Err(ApplicationError::FailedPrecondition);
            }
            *writes += 1;
            Ok(*writes)
        }
    }

    #[tokio::test]
    async fn validation_and_policy_gate_dispatch_and_failed_events_are_not_returned() {
        let anonymous = ExecutionContext::new(
            RequestId::generate(),
            CorrelationId::generate(),
            None,
            Actor::Anonymous,
        );
        let principal = ExecutionContext {
            actor: Actor::Principal(PrincipalId::generate()),
            ..anonymous
        };
        let mut writes = 0;
        let mut events = PendingEvents::default();
        for (valid, fail, context, expected) in [
            (false, false, &principal, ApplicationError::InvalidInput),
            (true, false, &anonymous, ApplicationError::PermissionDenied),
            (true, true, &principal, ApplicationError::FailedPrecondition),
        ] {
            assert_eq!(
                execute_command(
                    &Handler,
                    Increment { valid, fail },
                    context,
                    &mut writes,
                    &mut events
                )
                .await,
                Err(expected)
            );
            assert_eq!(writes, 0);
            assert!(events.as_slice().is_empty());
        }
        let outcome = execute_command(
            &Handler,
            Increment {
                valid: true,
                fail: false,
            },
            &principal,
            &mut writes,
            &mut events,
        )
        .await;
        assert_eq!(outcome, Ok(1));
        assert_eq!(events.as_slice().len(), 1);
    }
}
