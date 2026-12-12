use uuid::Uuid;
use vietstar_application::ApplicationError;
use vietstar_idempotency::{Fingerprint, IdempotencyError, Scope};

#[test]
fn errors_map_to_sanitized_application_categories() {
    for (error, expected) in [
        (
            IdempotencyError::InvalidScope,
            ApplicationError::InvalidInput,
        ),
        (IdempotencyError::Conflict, ApplicationError::Conflict),
        (
            IdempotencyError::AlreadyCompleted,
            ApplicationError::Internal,
        ),
        (
            IdempotencyError::InvalidRetention,
            ApplicationError::Internal,
        ),
        (
            IdempotencyError::InvalidCleanupLimit,
            ApplicationError::Internal,
        ),
        (
            IdempotencyError::Database(sqlx::Error::PoolTimedOut),
            ApplicationError::Infrastructure,
        ),
    ] {
        assert_eq!(ApplicationError::from(error), expected);
    }
}

#[test]
fn fingerprints_hash_canonical_request_bytes() {
    let fingerprint = Fingerprint::sha256(b"increment:1");
    assert_eq!(fingerprint, Fingerprint::sha256(b"increment:1"));
    assert_ne!(fingerprint, Fingerprint::sha256(b"increment:2"));
}

#[test]
fn scopes_require_a_valid_command_and_opaque_key() {
    let caller = Uuid::from_u128(1);
    let scope = Scope::new(caller, "fixture.increment", "request-01").unwrap();

    assert_ne!(
        scope,
        Scope::new(Uuid::from_u128(2), "fixture.increment", "request-01").unwrap(),
    );
    assert_ne!(
        scope,
        Scope::new(caller, "fixture.decrement", "request-01").unwrap(),
    );
    assert_ne!(
        scope,
        Scope::new(caller, "fixture.increment", "request-02").unwrap(),
    );
    assert!(Scope::new(caller, "", "request-01").is_err());
    assert!(Scope::new(caller, "invalid command", "request-01").is_err());
    assert!(Scope::new(caller, "fixture.increment", "").is_err());
    assert!(Scope::new(caller, "fixture.increment", "abc\n123").is_err());
    assert!(Scope::new(caller, "fixture.increment", &"x".repeat(257)).is_err());
}
