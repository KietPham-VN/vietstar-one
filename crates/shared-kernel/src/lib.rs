mod context;
mod event;
mod identity;
mod value;

pub use context::{Actor, Clock, ExecutionContext, FixedClock, SystemClock, Timestamp};
pub use event::{AggregateRef, EventMetadata};
pub use identity::{
    AggregateId, CausationId, CorrelationId, EventId, PrincipalId, RequestId, SessionId,
};
pub use value::{AggregateVersion, Currency, Money};

#[derive(Debug, Clone, Copy, PartialEq, Eq, thiserror::Error)]
pub enum DomainError {
    #[error("identifier must be a UUIDv7")]
    InvalidIdentifier,
    #[error("aggregate version cannot be negative")]
    InvalidAggregateVersion,
    #[error("aggregate version limit reached")]
    AggregateVersionExhausted,
    #[error("currency must contain three uppercase ASCII letters")]
    InvalidCurrency,
    #[error("monetary amounts use different currencies")]
    CurrencyMismatch,
    #[error("monetary amount exceeds decimal range")]
    AmountOverflow,
    #[error("event and aggregate names must use 1 to 128 ASCII identifier characters")]
    InvalidEventName,
    #[error("events require a positive aggregate version")]
    UncommittedAggregateVersion,
}
