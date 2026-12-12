use vietstar_database::{VersionedUpdateError, require_updated};

#[test]
fn exactly_one_aggregate_version_must_be_updated() {
    assert_eq!(require_updated(1), Ok(()));
    assert_eq!(require_updated(0), Err(VersionedUpdateError::Stale));
    assert_eq!(require_updated(2), Err(VersionedUpdateError::MultipleRows));
}
