use tonic::{Code, Status, metadata::MetadataValue};
use vietstar_application::ApplicationError;

/// Use only the bounded public category for gRPC messages and trailers.
pub fn application_status(error: ApplicationError) -> Status {
    let code = match error {
        ApplicationError::InvalidInput => Code::InvalidArgument,
        ApplicationError::NotFound => Code::NotFound,
        ApplicationError::Conflict => Code::AlreadyExists,
        ApplicationError::FailedPrecondition => Code::FailedPrecondition,
        ApplicationError::Unauthenticated => Code::Unauthenticated,
        ApplicationError::PermissionDenied => Code::PermissionDenied,
        ApplicationError::ResourceExhausted => Code::ResourceExhausted,
        ApplicationError::ConcurrencyConflict => Code::Aborted,
        ApplicationError::Infrastructure => Code::Unavailable,
        ApplicationError::Internal => Code::Internal,
    };
    let mut status = Status::new(code, error.to_string());
    status.metadata_mut().insert(
        "vietstar-error-code",
        MetadataValue::from_static(error.code()),
    );
    status
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn exposes_stable_categories_instead_of_internal_details() {
        for (error, code) in [
            (ApplicationError::InvalidInput, Code::InvalidArgument),
            (ApplicationError::NotFound, Code::NotFound),
            (ApplicationError::Conflict, Code::AlreadyExists),
            (
                ApplicationError::FailedPrecondition,
                Code::FailedPrecondition,
            ),
            (ApplicationError::Unauthenticated, Code::Unauthenticated),
            (ApplicationError::PermissionDenied, Code::PermissionDenied),
            (ApplicationError::ResourceExhausted, Code::ResourceExhausted),
            (ApplicationError::ConcurrencyConflict, Code::Aborted),
            (ApplicationError::Infrastructure, Code::Unavailable),
            (ApplicationError::Internal, Code::Internal),
        ] {
            let status = application_status(error);
            assert_eq!(status.code(), code);
            assert_eq!(
                status.metadata().get("vietstar-error-code").unwrap(),
                error.code()
            );
            assert_eq!(status.message(), error.to_string());
        }
    }
}
