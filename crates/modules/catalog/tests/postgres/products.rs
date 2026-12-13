use crate::harness::*;

#[sqlx::test(migrations = "../../database/migrations")]
async fn drafts_stay_private_until_published_with_a_photograph(pool: PgPool) -> TestResult {
    let h = harness(pool).await;
    let draft = h.create("linea-pb").await;
    assert_eq!((draft.status, draft.version), (ProductStatus::Draft, 1));

    // Drafts are invisible publicly, by list and by slug.
    assert!(
        h.catalog
            .list_published(&public(), 12, None)
            .await?
            .products
            .is_empty()
    );
    assert_eq!(
        h.catalog.get_published("linea-pb").await.unwrap_err(),
        ApplicationError::NotFound
    );

    // Publishing needs a photograph.
    let refused = h
        .catalog
        .change_status(&h.admin, &draft.id.to_string(), 1, Transition::Publish)
        .await;
    assert_eq!(refused.unwrap_err(), ApplicationError::FailedPrecondition);

    let with_photo = h.upload(&draft, "Mặt trước máy").await;
    assert_eq!(with_photo.images.len(), 1);
    assert_eq!(with_photo.version, 2);
    let published = h.transition(&with_photo, Transition::Publish).await;
    assert_eq!(published.status, ProductStatus::Published);
    assert!(published.published_at.is_some());

    let page = h.catalog.list_published(&public(), 12, None).await?;
    assert_eq!(page.products.len(), 1);
    let summary = &page.products[0];
    assert_eq!(summary.image_count, 1);
    assert_eq!(
        summary.cover.as_ref().map(|c| c.alt_text.as_str()),
        Some("Mặt trước máy")
    );
    assert_eq!(h.catalog.get_published("linea-pb").await?.id, draft.id);

    // Filters and search.
    let grinders = ProductFilter {
        category: Some("grinder"),
        ..public()
    };
    assert!(
        h.catalog
            .list_published(&grinders, 12, None)
            .await?
            .products
            .is_empty()
    );
    let search = ProductFilter {
        query: "marzocco",
        ..public()
    };
    assert_eq!(
        h.catalog
            .list_published(&search, 12, None)
            .await?
            .products
            .len(),
        1
    );
    let wildcard = ProductFilter {
        query: "%",
        ..public()
    };
    assert!(
        h.catalog
            .list_published(&wildcard, 12, None)
            .await?
            .products
            .is_empty()
    );

    // Unpublishing hides it again; archived products cannot be edited.
    let unpublished = h.transition(&published, Transition::Unpublish).await;
    assert_eq!(
        h.catalog.get_published("linea-pb").await.unwrap_err(),
        ApplicationError::NotFound
    );
    let archived = h.transition(&unpublished, Transition::Archive).await;
    let edit = h
        .catalog
        .update_product(
            &h.admin,
            &archived.id.to_string(),
            archived.version,
            &input("linea-pb"),
        )
        .await;
    assert_eq!(edit.unwrap_err(), ApplicationError::FailedPrecondition);
    let restored = h.transition(&archived, Transition::Restore).await;
    assert_eq!(restored.status, ProductStatus::Draft);

    // Every change is audited and produced one outbox event per version.
    let events = h
        .count(
            "SELECT count(*) FROM outbox_events WHERE aggregate_id = $1",
            draft.id,
        )
        .await;
    assert_eq!(events, restored.version);
    let audits = h
        .count(
            "SELECT count(*) FROM audit_records WHERE resource_id = $1 AND resource_type = 'catalog.product'",
            draft.id,
        )
        .await;
    assert_eq!(audits, restored.version);
    Ok(())
}

#[sqlx::test(migrations = "../../database/migrations")]
async fn versions_slugs_and_idempotency_are_enforced(pool: PgPool) -> TestResult {
    let h = harness(pool).await;
    let first = h
        .catalog
        .create_product(&h.admin, &input("rancilio-c9"), Some("create-1"))
        .await?;
    let replay = h
        .catalog
        .create_product(&h.admin, &input("rancilio-c9"), Some("create-1"))
        .await?;
    assert_eq!(first.id, replay.id);
    // Same key, different request.
    let reused = h
        .catalog
        .create_product(&h.admin, &input("rancilio-c10"), Some("create-1"))
        .await;
    assert_eq!(reused.unwrap_err(), ApplicationError::Conflict);
    // Slugs are unique.
    let duplicate = h
        .catalog
        .create_product(&h.admin, &input("rancilio-c9"), None)
        .await;
    assert_eq!(duplicate.unwrap_err(), ApplicationError::Conflict);

    let updated = h
        .catalog
        .update_product(
            &h.admin,
            &first.id.to_string(),
            1,
            &input("rancilio-classe-9"),
        )
        .await?;
    assert_eq!(
        (updated.slug.as_str(), updated.version),
        ("rancilio-classe-9", 2)
    );
    let stale = h
        .catalog
        .update_product(&h.admin, &first.id.to_string(), 1, &input("rancilio-c9"))
        .await;
    assert_eq!(stale.unwrap_err(), ApplicationError::ConcurrencyConflict);
    let invalid = h
        .catalog
        .update_product(&h.admin, &first.id.to_string(), 2, &input("Not A Slug"))
        .await;
    assert_eq!(invalid.unwrap_err(), ApplicationError::InvalidInput);
    // Renaming onto another product's slug is the caller's conflict too.
    let other = h
        .catalog
        .create_product(&h.admin, &input("la-marzocco-linea"), None)
        .await?;
    let taken = h
        .catalog
        .update_product(
            &h.admin,
            &other.id.to_string(),
            1,
            &input("rancilio-classe-9"),
        )
        .await;
    assert_eq!(taken.unwrap_err(), ApplicationError::Conflict);
    Ok(())
}

/// Makes every idempotency receipt write fail, so a command fails after its
/// business writes, audit records and events, just before commit.
async fn fail_receipt_writes(pool: &PgPool, enabled: bool) {
    let statements: &[&'static str] = if enabled {
        &[
            "CREATE FUNCTION test_fail_receipt() RETURNS trigger LANGUAGE plpgsql AS
             $$ BEGIN RAISE EXCEPTION 'injected receipt failure'; END $$",
            "CREATE TRIGGER test_fail_receipt BEFORE INSERT ON command_idempotency
             FOR EACH ROW EXECUTE FUNCTION test_fail_receipt()",
        ]
    } else {
        &["DROP TRIGGER test_fail_receipt ON command_idempotency"]
    };
    for statement in statements {
        sqlx::query(*statement).execute(pool).await.unwrap();
    }
}

async fn total(pool: &PgPool, sql: &'static str) -> i64 {
    sqlx::query_scalar(sql).fetch_one(pool).await.unwrap()
}

/// Pins the command pipeline before modules share it (Phase 05.4 B1): a
/// replay returns the stored result without writing again, even after the
/// product moved on; a command that fails just before commit leaves no
/// product, audit record, outbox event or receipt; keys need a principal.
#[sqlx::test(migrations = "../../database/migrations")]
async fn the_command_pipeline_replays_receipts_and_keeps_writes_atomic(pool: PgPool) -> TestResult {
    let h = harness(pool).await;
    let first = h
        .catalog
        .create_product(&h.admin, &input("gaggia-classic"), Some("pipeline-1"))
        .await?;
    h.catalog
        .update_product(&h.admin, &first.id.to_string(), 1, &input("gaggia-pro"))
        .await?;
    let replay = h
        .catalog
        .create_product(&h.admin, &input("gaggia-classic"), Some("pipeline-1"))
        .await?;
    assert_eq!(replay, first, "a replay returns the stored result");
    let events = "SELECT count(*) FROM outbox_events WHERE aggregate_id = $1";
    let audits = "SELECT count(*) FROM audit_records WHERE resource_id = $1";
    assert_eq!(h.count(events, first.id).await, 2, "create and update only");
    assert_eq!(h.count(audits, first.id).await, 2, "create and update only");

    let anonymous_key = h
        .catalog
        .create_product(&anonymous(), &input("faema-e61"), Some("pipeline-2"))
        .await;
    assert_eq!(
        anonymous_key.unwrap_err(),
        ApplicationError::Unauthenticated
    );

    let all_events = "SELECT count(*) FROM outbox_events";
    let all_audits = "SELECT count(*) FROM audit_records";
    let (events_before, audits_before) = (
        total(&h.pool, all_events).await,
        total(&h.pool, all_audits).await,
    );
    fail_receipt_writes(&h.pool, true).await;
    let failed = h
        .catalog
        .create_product(&h.admin, &input("faema-e61"), Some("pipeline-3"))
        .await;
    assert_eq!(failed.unwrap_err(), ApplicationError::Infrastructure);
    fail_receipt_writes(&h.pool, false).await;
    let products: i64 =
        sqlx::query_scalar("SELECT count(*) FROM catalog_products WHERE slug = 'faema-e61'")
            .fetch_one(&h.pool)
            .await?;
    assert_eq!(products, 0, "the product write is rolled back");
    assert_eq!(total(&h.pool, all_events).await, events_before);
    assert_eq!(total(&h.pool, all_audits).await, audits_before);
    // Nothing was stored under the key, so the retry runs the command.
    let retried = h
        .catalog
        .create_product(&h.admin, &input("faema-e61"), Some("pipeline-3"))
        .await?;
    assert_eq!((retried.slug.as_str(), retried.version), ("faema-e61", 1));
    assert_eq!(h.count(events, retried.id).await, 1);
    Ok(())
}

#[sqlx::test(migrations = "../../database/migrations")]
async fn site_contact_is_versioned_and_public(pool: PgPool) -> TestResult {
    let h = harness(pool).await;
    let empty = h.catalog.site_contact().await?;
    assert_eq!((empty.version, empty.phone.as_str()), (0, ""));
    let contact = SiteContact {
        company_name: "Vietstar".into(),
        phone: "+84 28 1234 5678".into(),
        email: "Sales@Example.vn".into(),
        address: "TP. Hồ Chí Minh".into(),
        business_hours: "8:00 – 17:30".into(),
        map_url: String::new(),
        zalo_phone: "0901 234 567".into(),
    };
    let saved = h.catalog.update_site_contact(&h.admin, 0, &contact).await?;
    assert_eq!(
        (saved.version, saved.email.as_str()),
        (1, "sales@example.vn")
    );
    assert_eq!(h.catalog.site_contact().await?.phone, "+84 28 1234 5678");
    for stale in [0, 5] {
        assert_eq!(
            h.catalog
                .update_site_contact(&h.admin, stale, &contact)
                .await
                .unwrap_err(),
            ApplicationError::ConcurrencyConflict
        );
    }
    let nobody = h.staff("no.site", &["catalog.products.update"]).await;
    assert_eq!(
        h.catalog
            .update_site_contact(&nobody, 1, &contact)
            .await
            .unwrap_err(),
        ApplicationError::PermissionDenied
    );
    Ok(())
}
