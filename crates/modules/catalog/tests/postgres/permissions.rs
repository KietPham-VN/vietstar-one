use crate::harness::*;

#[sqlx::test(migrations = "../../database/migrations")]
async fn staff_operations_require_catalog_permissions(pool: PgPool) -> TestResult {
    let h = harness(pool).await;
    let product = h.create("eagle-one").await;
    let id = product.id.to_string();
    let nobody = h.staff("no.access", &[]).await;
    let reader = h.staff("catalog.reader", &["catalog.products.read"]).await;
    let editor = h
        .staff(
            "catalog.editor",
            &[
                "catalog.products.read",
                "catalog.products.update",
                "catalog.photos.manage",
            ],
        )
        .await;

    assert_eq!(
        h.catalog
            .create_product(&anonymous(), &input("x-anon"), None)
            .await
            .unwrap_err(),
        ApplicationError::Unauthenticated
    );
    for context in [&nobody, &reader, &editor] {
        assert_eq!(
            h.catalog
                .create_product(context, &input("x-staff"), None)
                .await
                .unwrap_err(),
            ApplicationError::PermissionDenied
        );
    }
    assert_eq!(
        h.catalog
            .list_products(&nobody, &ProductFilter::default(), 20, None)
            .await
            .unwrap_err(),
        ApplicationError::PermissionDenied
    );
    assert_eq!(
        h.catalog
            .list_products(&reader, &ProductFilter::default(), 20, None)
            .await?
            .products
            .len(),
        1
    );
    // Readers may not edit, and permission is checked before an upload is stored.
    assert_eq!(
        h.catalog
            .upload_image(&reader, &id, 1, photo(), "", None)
            .await
            .unwrap_err(),
        ApplicationError::PermissionDenied
    );
    let uploaded = h
        .catalog
        .upload_image(&editor, &id, 1, photo(), "Ảnh chụp", None)
        .await?;
    // Editors may not publish.
    assert_eq!(
        h.catalog
            .change_status(&editor, &id, uploaded.product.version, Transition::Publish)
            .await
            .unwrap_err(),
        ApplicationError::PermissionDenied
    );

    // Photographs of a draft are visible only to catalog readers.
    let image = uploaded.image_id.to_string();
    for context in [None, Some(&nobody)] {
        assert!(
            h.catalog
                .media_object(context, &image, Variant::Display)
                .await?
                .is_none()
        );
    }
    let staff_view = h
        .catalog
        .media_object(Some(&reader), &image, Variant::Thumbnail)
        .await?
        .expect("readers see draft photographs");
    assert!(!staff_view.public);
    h.transition(&uploaded.product, Transition::Publish).await;
    let public = h
        .catalog
        .media_object(None, &image, Variant::Display)
        .await?
        .expect("published photographs are public");
    assert!(public.public);
    assert_eq!(&public.bytes[..2], &[0xFF, 0xD8], "served as JPEG");
    // Audit defect D8: access comes from the database alone, so a cache
    // revalidation is answered without reading the object.
    let key: String =
        sqlx::query_scalar("SELECT display_key FROM catalog_product_images WHERE id = $1")
            .bind(uploaded.image_id)
            .fetch_one(&h.pool)
            .await?;
    h.media.delete_quietly(std::slice::from_ref(&key)).await;
    let access = h
        .catalog
        .media_access(None, &image, Variant::Display)
        .await?
        .expect("access does not read the object");
    assert!(access.public);
    assert!(h.catalog.media_bytes(&access).await?.is_none());
    assert!(
        h.catalog
            .media_object(None, "not-a-uuid", Variant::Display)
            .await?
            .is_none()
    );
    Ok(())
}

fn user_of(context: &ExecutionContext) -> String {
    match context.actor {
        Actor::Principal(principal) => principal.as_uuid().to_string(),
        _ => unreachable!("staff contexts are signed in"),
    }
}

#[sqlx::test(migrations = "../../database/migrations")]
async fn photographs_and_live_products_need_their_own_permissions(pool: PgPool) -> TestResult {
    let h = harness(pool).await;
    let draft = h.create("rocket-r58").await;
    let id = draft.id.to_string();
    // Product details only: no photographs, nothing live.
    let writer = h
        .staff(
            "catalog.writer",
            &["catalog.products.read", "catalog.products.update"],
        )
        .await;
    let photographer = h
        .staff(
            "catalog.photographer",
            &["catalog.products.read", "catalog.photos.manage"],
        )
        .await;
    let publisher = h
        .staff(
            "catalog.publisher",
            &[
                "catalog.products.read",
                "catalog.products.update",
                "catalog.photos.manage",
                "catalog.products.publish",
            ],
        )
        .await;
    fn denied<T>(result: Result<T, ApplicationError>) {
        assert_eq!(
            result.map(|_| ()).unwrap_err(),
            ApplicationError::PermissionDenied
        );
    }

    denied(
        h.catalog
            .upload_image(&writer, &id, draft.version, photo(), "", None)
            .await,
    );
    let edited = h
        .catalog
        .update_product(&writer, &id, draft.version, &input("rocket-r58"))
        .await?;
    denied(
        h.catalog
            .update_product(&photographer, &id, edited.version, &input("rocket-r58"))
            .await,
    );
    let uploaded = h
        .catalog
        .upload_image(
            &photographer,
            &id,
            edited.version,
            photo(),
            "Mặt trước",
            None,
        )
        .await?;
    let second = h
        .catalog
        .upload_image(
            &photographer,
            &id,
            uploaded.product.version,
            photo(),
            "",
            None,
        )
        .await?;
    let live = h.transition(&second.product, Transition::Publish).await;

    // A published product's content is live: changing it also needs the
    // permission to publish, for details and photographs alike.
    denied(
        h.catalog
            .update_product(&writer, &id, live.version, &input("rocket-r58"))
            .await,
    );
    let image = second.image_id.to_string();
    denied(
        h.catalog
            .upload_image(&photographer, &id, live.version, photo(), "", None)
            .await,
    );
    denied(
        h.catalog
            .update_image(&photographer, &id, live.version, &image, "Mặt bên")
            .await,
    );
    denied(
        h.catalog
            .delete_image(&photographer, &id, live.version, &image)
            .await,
    );
    let changed = h
        .catalog
        .update_product(&publisher, &id, live.version, &input("rocket-r58"))
        .await?;
    let changed = h
        .catalog
        .delete_image(&publisher, &id, changed.version, &image)
        .await?;
    assert_eq!(changed.images.len(), 1);
    // The last photograph of a published product stays.
    assert_eq!(
        h.catalog
            .delete_image(
                &publisher,
                &id,
                changed.version,
                &changed.images[0].id.to_string()
            )
            .await
            .unwrap_err(),
        ApplicationError::FailedPrecondition
    );

    // Revoking a grant takes effect on the next request.
    let drafted = h.transition(&changed, Transition::Unpublish).await;
    let grant = h
        .identity
        .grant_permission(
            &h.admin,
            &user_of(&writer),
            "catalog.photos.manage",
            Scope::Global,
            None,
        )
        .await?;
    let with_grant = h
        .catalog
        .update_image(
            &writer,
            &id,
            drafted.version,
            &drafted.images[0].id.to_string(),
            "Ảnh bìa",
        )
        .await?;
    h.identity
        .revoke_permission(&h.admin, &grant.id.to_string())
        .await?;
    denied(
        h.catalog
            .update_image(
                &writer,
                &id,
                with_grant.version,
                &with_grant.images[0].id.to_string(),
                "Ảnh khác",
            )
            .await,
    );

    // Archived products and their photographs leave the website.
    let archived = h.transition(&with_grant, Transition::Archive).await;
    assert_eq!(
        h.catalog.get_published("rocket-r58").await.unwrap_err(),
        ApplicationError::NotFound
    );
    assert!(
        h.catalog
            .media_object(None, &archived.images[0].id.to_string(), Variant::Display)
            .await?
            .is_none()
    );
    Ok(())
}

#[sqlx::test(migrations = "../../database/migrations")]
async fn writes_need_read_access_and_archiving_live_products_needs_publish(
    pool: PgPool,
) -> TestResult {
    let h = harness(pool).await;
    let product = h.create("falcon-f1").await;
    let id = product.id.to_string();
    // Every staff product command returns the whole product, drafts included.
    let blind = h
        .staff(
            "catalog.blind",
            &[
                "catalog.products.create",
                "catalog.products.update",
                "catalog.products.archive",
                "catalog.photos.manage",
            ],
        )
        .await;
    refused(
        h.catalog
            .create_product(&blind, &input("x-blind"), None)
            .await,
    );
    refused(
        h.catalog
            .update_product(&blind, &id, product.version, &input("falcon-f1"))
            .await,
    );
    refused(
        h.catalog
            .upload_image(&blind, &id, product.version, photo(), "", None)
            .await,
    );
    refused(
        h.catalog
            .change_status(&blind, &id, product.version, Transition::Archive)
            .await,
    );

    let archiver = h
        .staff(
            "catalog.archiver",
            &["catalog.products.read", "catalog.products.archive"],
        )
        .await;
    let live = h
        .transition(&h.upload(&product, "").await, Transition::Publish)
        .await;
    // Archiving takes a live product off the website: that is publishing work.
    refused(
        h.catalog
            .change_status(&archiver, &id, live.version, Transition::Archive)
            .await,
    );
    let draft = h.transition(&live, Transition::Unpublish).await;
    h.catalog
        .change_status(&archiver, &id, draft.version, Transition::Archive)
        .await?;
    Ok(())
}
