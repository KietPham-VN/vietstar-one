//! PostgreSQL failures as application errors. Callers learn only the
//! category; the SQLSTATE and constraint name go to the log.

use std::borrow::Cow;
use vietstar_application::ApplicationError;

/// The SQLSTATE of a database error, for logs and classification.
pub fn sqlstate(error: &sqlx::Error) -> Option<Cow<'_, str>> {
    error.as_database_error().and_then(|source| source.code())
}

/// True for PostgreSQL unique violations (SQLSTATE 23505).
pub fn is_unique_violation(error: &sqlx::Error) -> bool {
    sqlstate(error).as_deref() == Some("23505")
}

/// Maps a database failure for `module`. Deadlocks and serialization
/// failures are retryable concurrency conflicts; anything else is an
/// infrastructure failure. A module that treats a particular constraint as
/// the caller's conflict checks for it before calling this.
pub fn application_error(error: &sqlx::Error, module: &'static str) -> ApplicationError {
    let source = error.as_database_error();
    classify(
        source.and_then(|source| source.code()).as_deref(),
        source.and_then(|source| source.constraint()),
        module,
    )
}

/// [`application_error`] on the parts of an error, for modules that check
/// their own constraints first and for tests.
pub fn classify(
    sqlstate: Option<&str>,
    constraint: Option<&str>,
    module: &'static str,
) -> ApplicationError {
    match sqlstate {
        Some("40001" | "40P01") => ApplicationError::ConcurrencyConflict,
        _ => {
            tracing::warn!(module, ?sqlstate, ?constraint, "database operation failed");
            ApplicationError::Infrastructure
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_deadlocks_and_serialization_failures_are_retryable() {
        for code in ["40001", "40P01"] {
            assert_eq!(
                classify(Some(code), None, "test"),
                ApplicationError::ConcurrencyConflict
            );
        }
        for code in [Some("23505"), Some("23503"), Some("08006"), None] {
            assert_eq!(
                classify(code, Some("any_key"), "test"),
                ApplicationError::Infrastructure
            );
        }
    }
}
