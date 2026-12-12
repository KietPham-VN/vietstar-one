use crate::ApplicationError;
use serde::Serialize;
use serde_json::Value;
use vietstar_shared_kernel::EventMetadata;

#[derive(Debug, Clone, PartialEq)]
pub struct PendingEvent {
    pub metadata: EventMetadata,
    pub payload: Value,
}

#[derive(Debug, Default)]
pub struct PendingEvents(Vec<PendingEvent>);

impl PendingEvents {
    pub fn record(
        &mut self,
        metadata: EventMetadata,
        payload: &impl Serialize,
    ) -> Result<(), ApplicationError> {
        metadata.validate()?;
        let payload = serde_json::to_value(payload).map_err(|_| ApplicationError::Internal)?;
        self.0.push(PendingEvent { metadata, payload });
        Ok(())
    }

    pub fn as_slice(&self) -> &[PendingEvent] {
        &self.0
    }

    pub fn iter(&self) -> std::slice::Iter<'_, PendingEvent> {
        self.0.iter()
    }

    pub(crate) fn append(&mut self, mut pending: Self) {
        self.0.append(&mut pending.0);
    }
}
