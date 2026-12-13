//! Catalog commands and queries against PostgreSQL. Each test runs in its own
//! database created by the SQLx test harness from the real migrations, with
//! photographs kept in an in-memory object store.

use bytes::Bytes;
use image::{ImageEncoder, Rgb, RgbImage, codecs::png::PngEncoder};
use object_store::memory::InMemory;
use sqlx::PgPool;
use std::sync::{Arc, Mutex};
use vietstar_application::ApplicationError;
use vietstar_catalog::{
    Catalog, CatalogConfig, ProductFilter, ProductView, Transition,
    domain::{ProductInput, ProductStatus, SiteContact},
    media::{ImageKeys, MediaStore, Variant},
};
use vietstar_identity::{
    GlobalScopeOnly, Identity, IdentityConfig, LoginInput, NewUser,
    domain::Scope,
    mail::{LinkMail, LinkPurpose, MailSink},
    maintenance::{self, AdminAccount, BootstrapOutcome},
    password::{HashingConfig, PasswordHasher},
    session::{ClientInfo, SessionKind},
};
use vietstar_shared_kernel::{Actor, CorrelationId, ExecutionContext, PrincipalId, RequestId};

type TestResult = Result<(), Box<dyn std::error::Error + Send + Sync>>;

const ADMIN_PASSWORD: &str = "correct horse battery staple";
const PASSWORD: &str = "a quiet harbour at dawn";

#[derive(Default)]
struct Mailbox(Mutex<Vec<LinkMail>>);

impl MailSink for Mailbox {
    fn deliver(&self, mail: LinkMail) {
        self.0.lock().unwrap().push(mail);
    }
}

struct Harness {
    pool: PgPool,
    identity: Identity,
    catalog: Catalog,
    media: MediaStore,
    mail: Arc<Mailbox>,
    admin: ExecutionContext,
}

fn anonymous() -> ExecutionContext {
    ExecutionContext::new(
        RequestId::generate(),
        CorrelationId::generate(),
        None,
        Actor::Anonymous,
    )
}

async fn login(identity: &Identity, who: &str, password: &str) -> ExecutionContext {
    let outcome = identity
        .login(
            &anonymous(),
            LoginInput {
                identifier: who,
                password,
                kind: SessionKind::Browser,
                client: &ClientInfo {
                    user_agent: "catalog-tests".into(),
                    address: None,
                },
                replaces: None,
            },
        )
        .await
        .unwrap();
    ExecutionContext::new(
        RequestId::generate(),
        CorrelationId::generate(),
        None,
        Actor::Principal(PrincipalId::try_from(outcome.user.id).unwrap()),
    )
    .with_session(outcome.session.id)
}

async fn harness(pool: PgPool) -> Harness {
    let hasher = Arc::new(
        PasswordHasher::new(HashingConfig {
            iterations: 2,
            max_concurrent: 4,
            ..HashingConfig::default()
        })
        .unwrap(),
    );
    let created = maintenance::bootstrap_admin(
        &pool,
        &hasher,
        &anonymous(),
        AdminAccount {
            username: "root.admin",
            email: "root@example.vn",
            display_name: "Root Administrator",
        },
        ADMIN_PASSWORD,
    )
    .await
    .unwrap();
    assert!(matches!(created, BootstrapOutcome::Created(_)));
    let mail = Arc::new(Mailbox::default());
    let identity = Identity::new(
        pool.clone(),
        hasher,
        IdentityConfig::default(),
        mail.clone(),
        Arc::new(GlobalScopeOnly),
    )
    .unwrap();
    let admin = login(&identity, "root.admin", ADMIN_PASSWORD).await;
    let media = MediaStore::new(Arc::new(InMemory::new()));
    let catalog = Catalog::new(pool.clone(), media.clone(), CatalogConfig::default());
    Harness {
        pool,
        identity,
        catalog,
        media,
        mail,
        admin,
    }
}

impl Harness {
    /// An active, signed-in user holding exactly `codes` through a role.
    async fn staff(&self, name: &str, codes: &[&str]) -> ExecutionContext {
        let user = self
            .identity
            .create_user(
                &self.admin,
                NewUser {
                    username: name,
                    email: &format!("{name}@example.vn"),
                    display_name: name,
                },
                None,
            )
            .await
            .unwrap();
        let token = self
            .mail
            .0
            .lock()
            .unwrap()
            .iter()
            .rev()
            .find(|mail| mail.to.as_str() == user.email && mail.purpose == LinkPurpose::Activation)
            .map(|mail| mail.token.clone())
            .unwrap();
        self.identity
            .activate_account(&anonymous(), token.expose(), PASSWORD)
            .await
            .unwrap();
        if !codes.is_empty() {
            let codes: Vec<String> = codes.iter().map(|code| (*code).to_owned()).collect();
            let role = self
                .identity
                .create_role(&self.admin, &format!("Role {name}"), "", &codes, None)
                .await
                .unwrap();
            self.identity
                .assign_role(
                    &self.admin,
                    &user.id.to_string(),
                    &role.id.to_string(),
                    Scope::Global,
                    None,
                )
                .await
                .unwrap();
        }
        login(&self.identity, name, PASSWORD).await
    }

    async fn create(&self, slug: &str) -> ProductView {
        self.catalog
            .create_product(&self.admin, &input(slug), None)
            .await
            .unwrap()
    }

    async fn upload(&self, product: &ProductView, alt: &str) -> ProductView {
        self.catalog
            .upload_image(
                &self.admin,
                &product.id.to_string(),
                product.version,
                photo(),
                alt,
                None,
            )
            .await
            .unwrap()
            .product
    }

    async fn transition(&self, product: &ProductView, transition: Transition) -> ProductView {
        self.catalog
            .change_status(
                &self.admin,
                &product.id.to_string(),
                product.version,
                transition,
            )
            .await
            .unwrap()
    }

    async fn count(&self, sql: &'static str, id: uuid::Uuid) -> i64 {
        sqlx::query_scalar(sql)
            .bind(id)
            .fetch_one(&self.pool)
            .await
            .unwrap()
    }
}

fn input(slug: &str) -> ProductInput<'_> {
    ProductInput {
        slug,
        name: "La Marzocco Linea PB",
        brand: "La Marzocco",
        model: "Linea PB 2GR",
        category: "espresso_machine",
        condition: "refurbished",
        summary: "Máy pha hai group đã tân trang.",
        description: "Kiểm tra áp suất và thay gioăng.",
        specifications: vec![("Điện áp", "220 V")],
        price_vnd: Some(145_000_000),
    }
}

fn photo() -> Bytes {
    let image = RgbImage::from_pixel(640, 480, Rgb([24, 61, 50]));
    let mut buffer = Vec::new();
    PngEncoder::new(&mut buffer)
        .write_image(image.as_raw(), 640, 480, image::ExtendedColorType::Rgb8)
        .unwrap();
    Bytes::from(buffer)
}

fn public() -> ProductFilter<'static> {
    ProductFilter::default()
}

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
async fn search_ignores_case_and_vietnamese_accents(pool: PgPool) -> TestResult {
    let h = harness(pool).await;
    let products = [
        (
            "ek43",
            "Máy xay cà phê Mahlkönig",
            "Mahlkönig",
            "EK-43",
            "grinder",
            "used",
        ),
        (
            "linea",
            "Máy pha La Marzocco Linea",
            "La Marzocco",
            "Linea PB",
            "espresso_machine",
            "new",
        ),
        (
            "dau-loc",
            "Đầu lọc nước BWT Bestmax",
            "BWT",
            "Bestmax M",
            "water_treatment",
            "new",
        ),
        (
            "tay-cam",
            "Tay cầm 58_mm 100% thép",
            "",
            "",
            "accessory",
            "refurbished",
        ),
    ];
    for (slug, name, brand, model, category, condition) in products {
        let mut product = input(slug);
        product.name = name;
        product.brand = brand;
        product.model = model;
        product.category = category;
        product.condition = condition;
        let created = h.catalog.create_product(&h.admin, &product, None).await?;
        let photographed = h.upload(&created, "").await;
        h.transition(&photographed, Transition::Publish).await;
    }
    let search = |query: &'static str| {
        let catalog = h.catalog.clone();
        async move {
            let mut slugs: Vec<String> = catalog
                .list_published(
                    &ProductFilter {
                        query,
                        ..ProductFilter::default()
                    },
                    50,
                    None,
                )
                .await
                .unwrap()
                .products
                .into_iter()
                .map(|product| product.slug)
                .collect();
            slugs.sort();
            slugs
        }
    };
    assert_eq!(search("may xay").await, ["ek43"]);
    assert_eq!(search("MÁY PHA").await, ["linea"]);
    assert_eq!(search("may").await, ["ek43", "linea"]);
    assert_eq!(search("dau loc").await, ["dau-loc"]);
    assert_eq!(search("ĐẦU LỌC").await, ["dau-loc"]);
    assert_eq!(search("đầu").await, ["dau-loc"]);
    assert_eq!(search("da qua su dung").await, ["ek43"]);
    assert_eq!(search("Đã qua sử dụng").await, ["ek43"]);
    assert_eq!(search("tan trang").await, ["tay-cam"]);
    assert_eq!(search("loc nuoc").await, ["dau-loc"]);
    assert_eq!(search("mahlkonig").await, ["ek43"]);
    assert_eq!(search("ek43").await, ["ek43"]);
    assert_eq!(search("EK-43").await, ["ek43"]);
    assert_eq!(search("la marzocco linea").await, ["linea"]);
    assert_eq!(search("bestmax").await, ["dau-loc"]);
    // Words may come in any order, and every word must match.
    assert_eq!(search("linea marzocco").await, ["linea"]);
    assert!(search("linea grinder-that-is-not-there").await.is_empty());
    // LIKE wildcards are literal.
    assert_eq!(search("100%").await, ["tay-cam"]);
    assert_eq!(search("58_mm").await, ["tay-cam"]);
    assert_eq!(search("%").await, ["tay-cam"]);
    assert_eq!(search("_").await, ["tay-cam"]);
    // Staff search uses the same rules.
    let staff = h
        .catalog
        .list_products(
            &h.admin,
            &ProductFilter {
                query: "may xay mahlkonig",
                ..ProductFilter::default()
            },
            50,
            None,
        )
        .await?;
    assert_eq!(staff.products.len(), 1);
    Ok(())
}

macro_rules! bulk_search {
    () => {
        "SELECT count(*) FROM catalog_products
         WHERE search_text LIKE catalog_search_normalize('%thử nghiệm 54321%')"
    };
}

/// Plan (as JSON text), matches and run time of the bulk search.
async fn timed_search(
    connection: &mut sqlx::PgConnection,
) -> Result<(String, i64, std::time::Duration), sqlx::Error> {
    let plan: serde_json::Value =
        sqlx::query_scalar(concat!("EXPLAIN (FORMAT JSON) ", bulk_search!()))
            .fetch_one(&mut *connection)
            .await?;
    let started = std::time::Instant::now();
    let found: i64 = sqlx::query_scalar(bulk_search!())
        .fetch_one(&mut *connection)
        .await?;
    Ok((plan.to_string(), found, started.elapsed()))
}

#[sqlx::test(migrations = "../../database/migrations")]
async fn search_uses_the_trigram_index(pool: PgPool) -> TestResult {
    let _h = harness(pool.clone()).await;
    // 100,000 products. At catalog sizes a sequential scan can be cheaper;
    // the index must still serve the search when the planner wants it.
    sqlx::query(
        "INSERT INTO catalog_products (id, slug, name, brand, model, category, condition, summary,
            description, specifications, price_vnd, status, version, created_at, updated_at,
            created_by, updated_by)
         SELECT gen_random_uuid(), 'bulk-' || n, 'Máy pha thử nghiệm ' || n, 'Brand' || (n % 97),
            'M-' || n, 'espresso_machine', 'new', '', '', '[]'::jsonb, NULL, 'draft', 1,
            clock_timestamp(), clock_timestamp(), u.id, u.id
         FROM generate_series(1, 100000) AS n, (SELECT id FROM identity_users LIMIT 1) AS u",
    )
    .execute(&pool)
    .await?;
    sqlx::query("ANALYZE catalog_products")
        .execute(&pool)
        .await?;
    let mut connection = pool.acquire().await?;
    let (chosen, found, elapsed) = timed_search(&mut connection).await?;
    assert_eq!(found, 1);
    println!(
        "planner's choice over 100,000 products: {elapsed:?}, index used: {}",
        chosen.contains("catalog_products_search")
    );
    sqlx::query("SET enable_seqscan = off")
        .execute(&mut *connection)
        .await?;
    let (indexed, found, elapsed) = timed_search(&mut connection).await?;
    assert_eq!(found, 1);
    assert!(
        indexed.contains("catalog_products_search"),
        "the trigram index serves accent-insensitive search: {indexed}"
    );
    println!("trigram index over 100,000 products: {elapsed:?}");
    Ok(())
}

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

fn refused<T>(result: Result<T, ApplicationError>) {
    assert_eq!(
        result.map(|_| ()).unwrap_err(),
        ApplicationError::PermissionDenied
    );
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

async fn intents(pool: &PgPool) -> sqlx::Result<i64> {
    sqlx::query_scalar("SELECT count(*) FROM catalog_media_uploads")
        .fetch_one(pool)
        .await
}

async fn stored(media: &MediaStore) -> usize {
    use futures_util::StreamExt;
    media.objects().count().await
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
