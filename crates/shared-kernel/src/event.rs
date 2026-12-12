use crate::{
    AggregateId, AggregateVersion, CausationId, Clock, CorrelationId, DomainError, EventId,
    ExecutionContext, Timestamp,
};
use std::num::NonZeroU16;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AggregateRef {
    pub id: AggregateId,
    pub aggregate_type: String,
    pub version: AggregateVersion,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EventMetadata {
    pub event_id: EventId,
    pub aggregate_id: AggregateId,
    pub aggregate_type: String,
    pub aggregate_version: AggregateVersion,
    pub event_type: String,
    pub schema_version: NonZeroU16,
    pub correlation_id: CorrelationId,
    pub causation_id: Option<CausationId>,
    pub created_at: Timestamp,
}

impl EventMetadata {
    pub fn new(
        aggregate: AggregateRef,
        event_type: impl Into<String>,
        schema_version: NonZeroU16,
        context: &ExecutionContext,
        clock: &impl Clock,
    ) -> Result<Self, DomainError> {
        let event = Self {
            event_id: EventId::generate(),
            aggregate_id: aggregate.id,
            aggregate_type: aggregate.aggregate_type,
            aggregate_version: aggregate.version,
            event_type: event_type.into(),
            schema_version,
            correlation_id: context.correlation_id,
            causation_id: Some(
                context
                    .causation_id
                    .unwrap_or_else(|| context.request_id.into()),
            ),
            created_at: clock.now_utc(),
        };
        event.validate()?;
        Ok(event)
    }

    pub fn validate(&self) -> Result<(), DomainError> {
        fn valid_name(name: &str) -> bool {
            (1..=128).contains(&name.len())
                && name
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
        }

        if !valid_name(&self.aggregate_type) || !valid_name(&self.event_type) {
            return Err(DomainError::InvalidEventName);
        }
        if self.aggregate_version == AggregateVersion::INITIAL {
            return Err(DomainError::UncommittedAggregateVersion);
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{Actor, FixedClock, RequestId};

    #[test]
    fn event_preserves_correlated_request_and_uses_injected_time() {
        let ctx = ExecutionContext::new(
            RequestId::generate(),
            CorrelationId::generate(),
            None,
            Actor::Anonymous,
        );
        let timestamp = Timestamp::from_timestamp(42, 0).unwrap();
        let clock = FixedClock::new(timestamp);
        let event = EventMetadata::new(
            AggregateRef {
                id: AggregateId::generate(),
                aggregate_type: "fixture".into(),
                version: AggregateVersion::new(1).unwrap(),
            },
            "fixture.updated",
            NonZeroU16::MIN,
            &ctx,
            &clock,
        )
        .unwrap();
        assert_eq!(event.correlation_id, ctx.correlation_id);
        assert_eq!(event.causation_id, Some(ctx.request_id.into()));
        assert_eq!(event.created_at, timestamp);
    }
}
