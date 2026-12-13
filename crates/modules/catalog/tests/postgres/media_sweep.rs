use crate::harness::*;

#[sqlx::test(migrations = "../../database/migrations")]
async fn the_media_sweep_removes_only_unreferenced_objects(pool: PgPool) -> TestResult {
    let h = harness(pool).await;
    let product = h.create("sweep").await;
    let kept = h.upload(&product, "").await;
    let orphan = ImageKeys::new(product.id, uuid::Uuid::now_v7());
    h.media
        .put(&orphan.display, Bytes::from_static(b"x"))
        .await?;
    h.media
        .put(&orphan.thumbnail, Bytes::from_static(b"x"))
        .await?;

    // Within the grace period nothing is removed: an upload may be in flight.
    let report = h
        .catalog
        .sweep_orphaned_media(vietstar_catalog::ORPHAN_GRACE)
        .await?;
    assert_eq!((report.scanned, report.deleted), (4, 0));
    let report = h
        .catalog
        .sweep_orphaned_media(std::time::Duration::ZERO)
        .await?;
    assert_eq!((report.scanned, report.deleted), (4, 2));
    assert!(h.media.get(&orphan.display).await?.is_none());
    let image = kept.images[0].id.to_string();
    assert!(
        h.catalog
            .media_object(Some(&h.admin), &image, Variant::Display)
            .await?
            .is_some()
    );
    Ok(())
}

#[sqlx::test(migrations = "../../database/migrations")]
async fn the_sweep_refuses_a_database_that_records_no_photograph(pool: PgPool) -> TestResult {
    let h = harness(pool).await;
    // Storage holds renditions this (fresh, restored or mistaken) database
    // knows nothing about.
    let keys = ImageKeys::new(uuid::Uuid::now_v7(), uuid::Uuid::now_v7());
    h.media.put(&keys.display, Bytes::from_static(b"x")).await?;
    assert_eq!(
        h.catalog
            .sweep_orphaned_media(std::time::Duration::ZERO)
            .await
            .unwrap_err(),
        ApplicationError::FailedPrecondition
    );
    assert!(h.media.get(&keys.display).await?.is_some());
    Ok(())
}

#[sqlx::test(migrations = "../../database/migrations")]
async fn only_one_media_sweep_runs_at_a_time(pool: PgPool) -> TestResult {
    let h = harness(pool).await;
    let mut other = h.pool.acquire().await?;
    sqlx::query("SELECT pg_advisory_lock($1)")
        .bind(0x5653_4d45_4449_4131_i64)
        .execute(&mut *other)
        .await?;
    let report = h
        .catalog
        .sweep_orphaned_media(std::time::Duration::ZERO)
        .await?;
    assert!(report.skipped);
    sqlx::query("SELECT pg_advisory_unlock($1)")
        .bind(0x5653_4d45_4449_4131_i64)
        .execute(&mut *other)
        .await?;
    assert!(
        !h.catalog
            .sweep_orphaned_media(std::time::Duration::ZERO)
            .await?
            .skipped
    );
    Ok(())
}
