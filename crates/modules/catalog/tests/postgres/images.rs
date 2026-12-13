use crate::harness::*;

#[sqlx::test(migrations = "../../database/migrations")]
async fn images_are_ordered_captioned_and_removed_from_storage(pool: PgPool) -> TestResult {
    let h = harness(pool).await;
    let product = h.create("appia-life").await;
    let id = product.id.to_string();
    let first = h.upload(&product, "Một").await;
    let second = h.upload(&first, "Hai").await;
    let [a, b] = [second.images[0].id, second.images[1].id];
    assert_eq!(
        second.images.iter().map(|i| i.position).collect::<Vec<_>>(),
        [0, 1]
    );

    // Uploads that are not images are rejected and store nothing new.
    let rejected = h
        .catalog
        .upload_image(
            &h.admin,
            &id,
            second.version,
            Bytes::from_static(b"<svg/>"),
            "",
            None,
        )
        .await;
    assert_eq!(rejected.unwrap_err(), ApplicationError::InvalidInput);

    let reordered = h
        .catalog
        .reorder_images(
            &h.admin,
            &id,
            second.version,
            &[b.to_string(), a.to_string()],
        )
        .await?;
    assert_eq!(reordered.images[0].id, b);
    let incomplete = h
        .catalog
        .reorder_images(&h.admin, &id, reordered.version, &[b.to_string()])
        .await;
    assert_eq!(incomplete.unwrap_err(), ApplicationError::InvalidInput);

    let captioned = h
        .catalog
        .update_image(
            &h.admin,
            &id,
            reordered.version,
            &a.to_string(),
            "  Mặt bên ",
        )
        .await?;
    assert_eq!(captioned.images[1].alt_text, "Mặt bên");

    let published = h.transition(&captioned, Transition::Publish).await;
    let keys = ImageKeys::new(product.id, b);
    assert!(h.media.get(&keys.display).await?.is_some());
    let removed = h
        .catalog
        .delete_image(&h.admin, &id, published.version, &b.to_string())
        .await?;
    assert_eq!(removed.images.len(), 1);
    assert_eq!(removed.images[0].position, 0);
    assert!(h.media.get(&keys.display).await?.is_none());
    assert!(h.media.get(&keys.thumbnail).await?.is_none());
    // A published product keeps its last photograph.
    let last = h
        .catalog
        .delete_image(&h.admin, &id, removed.version, &a.to_string())
        .await;
    assert_eq!(last.unwrap_err(), ApplicationError::FailedPrecondition);

    // A replayed upload returns the first result and stores nothing more.
    let draft = h.transition(&removed, Transition::Unpublish).await;
    let once = h
        .catalog
        .upload_image(&h.admin, &id, draft.version, photo(), "", Some("upload-1"))
        .await?;
    let again = h
        .catalog
        .upload_image(&h.admin, &id, draft.version, photo(), "", Some("upload-1"))
        .await?;
    assert_eq!(once.image_id, again.image_id);
    assert_eq!(
        h.count(
            "SELECT count(*) FROM catalog_product_images WHERE product_id = $1",
            product.id
        )
        .await,
        2
    );
    Ok(())
}

async fn intents(pool: &PgPool) -> sqlx::Result<i64> {
    sqlx::query_scalar("SELECT count(*) FROM catalog_media_uploads")
        .fetch_one(pool)
        .await
}

#[sqlx::test(migrations = "../../database/migrations")]
async fn uploads_consume_their_intent_and_rejected_uploads_store_nothing(
    pool: PgPool,
) -> TestResult {
    let h = harness(pool).await;
    let product = h.create("intent").await;
    let uploaded = h.upload(&product, "").await;
    assert_eq!(intents(&h.pool).await?, 0);
    assert_eq!(stored(&h.media).await, 2);
    // A stale version, an archived product and a missing product are all
    // refused before any processing slot, intent or object.
    let id = product.id.to_string();
    assert_eq!(
        h.catalog
            .upload_image(&h.admin, &id, product.version, photo(), "", None)
            .await
            .unwrap_err(),
        ApplicationError::ConcurrencyConflict
    );
    let archived = h.transition(&uploaded, Transition::Archive).await;
    assert_eq!(
        h.catalog
            .upload_image(&h.admin, &id, archived.version, photo(), "", None)
            .await
            .unwrap_err(),
        ApplicationError::FailedPrecondition
    );
    assert_eq!(
        h.catalog
            .upload_image(
                &h.admin,
                &uuid::Uuid::now_v7().to_string(),
                1,
                photo(),
                "",
                None
            )
            .await
            .unwrap_err(),
        ApplicationError::NotFound
    );
    assert_eq!(intents(&h.pool).await?, 0);
    assert_eq!(stored(&h.media).await, 2);
    Ok(())
}

#[sqlx::test(migrations = "../../database/migrations")]
async fn live_upload_intents_protect_objects_until_they_expire(pool: PgPool) -> TestResult {
    let h = harness(pool).await;
    let product = h.create("in-flight").await;
    h.upload(&product, "").await;
    // An upload that recorded its intent and stored its objects, but has not
    // committed its image yet.
    let image = uuid::Uuid::now_v7();
    sqlx::query("INSERT INTO catalog_media_uploads (image_id, product_id) VALUES ($1, $2)")
        .bind(image)
        .bind(product.id)
        .execute(&h.pool)
        .await?;
    let keys = ImageKeys::new(product.id, image);
    h.media.put(&keys.display, Bytes::from_static(b"x")).await?;
    h.media
        .put(&keys.thumbnail, Bytes::from_static(b"x"))
        .await?;

    let report = h
        .catalog
        .sweep_orphaned_media(std::time::Duration::ZERO)
        .await?;
    assert_eq!(
        (report.scanned, report.deleted, report.expired_intents),
        (4, 0, 0)
    );
    assert!(h.media.get(&keys.display).await?.is_some());

    sqlx::query("UPDATE catalog_media_uploads SET created_at = created_at - INTERVAL '2 days'")
        .execute(&h.pool)
        .await?;
    let report = h
        .catalog
        .sweep_orphaned_media(std::time::Duration::ZERO)
        .await?;
    assert_eq!(
        (report.scanned, report.deleted, report.expired_intents),
        (4, 2, 1)
    );
    assert!(h.media.get(&keys.display).await?.is_none());
    Ok(())
}
