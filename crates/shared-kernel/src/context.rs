use crate::{CausationId, CorrelationId, PrincipalId, RequestId};
use chrono::{DateTime, Utc};

pub type Timestamp = DateTime<Utc>;

pub trait Clock: Send + Sync {
    fn now_utc(&self) -> Timestamp;
}

#[derive(Debug, Clone, Copy)]
pub struct SystemClock;

impl Clock for SystemClock {
    fn now_utc(&self) -> Timestamp {
        Utc::now()
    }
}

#[derive(Debug, Clone, Copy)]
pub struct FixedClock(Timestamp);

impl FixedClock {
    pub const fn new(now: Timestamp) -> Self {
        Self(now)
    }
}

impl Clock for FixedClock {
    fn now_utc(&self) -> Timestamp {
        self.0
    }
}

/// Identity asserted by the host when it builds the execution context.
/// Authorization remains the responsibility of the command or query policy.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Actor {
    Anonymous,
    Principal(PrincipalId),
    Service(PrincipalId),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ExecutionContext {
    pub request_id: RequestId,
    pub correlation_id: CorrelationId,
    pub causation_id: Option<CausationId>,
    pub actor: Actor,
}

impl ExecutionContext {
    pub const fn new(
        request_id: RequestId,
        correlation_id: CorrelationId,
        causation_id: Option<CausationId>,
        actor: Actor,
    ) -> Self {
        Self {
            request_id,
            correlation_id,
            causation_id,
            actor,
        }
    }
}
