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
    domain::{ProductInput, SiteContact},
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
    assert_eq!((draft.status.as_str(), draft.version), ("draft", 1));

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
    assert_eq!(published.status, "published");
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
    assert_eq!(restored.status, "draft");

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
            &["catalog.products.read", "catalog.products.update"],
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
