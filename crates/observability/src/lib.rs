use tracing::{Span, field};
use vietstar_shared_kernel::{EventId, ExecutionContext};

pub fn command_span(operation: &'static str, context: &ExecutionContext) -> Span {
    request_span("command", operation, context)
}

pub fn query_span(operation: &'static str, context: &ExecutionContext) -> Span {
    request_span("query", operation, context)
}

pub fn transaction_span(operation: &'static str, context: &ExecutionContext) -> Span {
    request_span("transaction", operation, context)
}

pub fn event_attempt_span(event_id: EventId, attempt: u32) -> Span {
    tracing::info_span!("event_attempt", %event_id, attempt)
}

fn request_span(kind: &'static str, operation: &'static str, context: &ExecutionContext) -> Span {
    let span = tracing::info_span!(
        "application_operation",
        kind,
        operation,
        request_id = %context.request_id,
        correlation_id = %context.correlation_id,
        causation_id = field::Empty,
    );
    if let Some(causation_id) = context.causation_id {
        span.record("causation_id", field::display(causation_id));
    }
    span
}
