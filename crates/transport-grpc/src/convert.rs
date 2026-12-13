//! Conversions every gRPC service shares: application errors to statuses,
//! timestamps, page sizes and optional strings.

use crate::application_status;
use chrono::{DateTime, Utc};
use prost_types::{Duration, Timestamp};
use tonic::{Response, Status};
use vietstar_application::ApplicationError;

pub(crate) type Reply<T> = Result<Response<T>, Status>;

pub(crate) fn status(error: ApplicationError) -> Status {
    application_status(error)
}

pub(crate) fn invalid() -> Status {
    status(ApplicationError::InvalidInput)
}

pub(crate) fn timestamp(value: DateTime<Utc>) -> Timestamp {
    Timestamp {
        seconds: value.timestamp(),
        nanos: i32::try_from(value.timestamp_subsec_nanos()).unwrap_or(0),
    }
}

/// A protobuf duration; one beyond its range is clamped to the maximum.
pub(crate) fn duration(value: std::time::Duration) -> Duration {
    Duration::try_from(value).unwrap_or(Duration {
        seconds: i64::MAX,
        nanos: 999_999_999,
    })
}

/// An optional protobuf timestamp; one outside chrono's range is invalid.
pub(crate) fn from_timestamp(value: Option<Timestamp>) -> Result<Option<DateTime<Utc>>, Status> {
    value
        .map(|value| {
            u32::try_from(value.nanos)
                .ok()
                .and_then(|nanos| DateTime::from_timestamp(value.seconds, nanos))
                .ok_or_else(invalid)
        })
        .transpose()
}

/// A requested page size; negative sizes are invalid, zero is passed on.
pub(crate) fn page_size(value: i32) -> Result<u32, Status> {
    u32::try_from(value).map_err(|_| invalid())
}

/// Protobuf has no absent strings: an empty page token or idempotency key
/// means none was sent.
pub(crate) fn non_empty(value: &str) -> Option<&str> {
    (!value.is_empty()).then_some(value)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn conversions_refuse_what_protobuf_cannot_mean() {
        assert_eq!(page_size(25).unwrap(), 25);
        assert_eq!(page_size(0).unwrap(), 0);
        assert_eq!(
            page_size(-1).unwrap_err().code(),
            tonic::Code::InvalidArgument
        );
        assert_eq!(non_empty(""), None);
        assert_eq!(non_empty("k"), Some("k"));
        let at = DateTime::from_timestamp(1_765_000_000, 123).unwrap();
        assert_eq!(from_timestamp(Some(timestamp(at))).unwrap(), Some(at));
        assert_eq!(from_timestamp(None).unwrap(), None);
        let negative = Timestamp {
            seconds: 0,
            nanos: -1,
        };
        assert!(from_timestamp(Some(negative)).is_err());
    }
}
