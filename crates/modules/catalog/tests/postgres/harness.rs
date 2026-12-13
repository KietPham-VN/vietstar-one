//! Shared fixtures for the tests in this binary.

pub(crate) use bytes::Bytes;

pub(crate) use image::{ImageEncoder, Rgb, RgbImage, codecs::png::PngEncoder};

pub(crate) use object_store::memory::InMemory;

pub(crate) use sqlx::PgPool;

pub(crate) use std::sync::{Arc, Mutex};

pub(crate) use vietstar_application::ApplicationError;

pub(crate) use vietstar_catalog::{
    Catalog, CatalogConfig, ProductFilter, ProductView, Transition,
    domain::{ProductInput, ProductStatus, SiteContact},
    media::{ImageKeys, MediaStore, Variant},
};

pub(crate) use vietstar_identity::{
    GlobalScopeOnly, Identity, IdentityConfig, LoginInput, NewUser,
    domain::Scope,
    mail::{LinkMail, LinkPurpose, MailSink},
    maintenance::{self, AdminAccount, BootstrapOutcome},
    password::{HashingConfig, PasswordHasher},
    session::{ClientInfo, SessionKind},
};

pub(crate) use vietstar_shared_kernel::{
    Actor, CorrelationId, ExecutionContext, PrincipalId, RequestId,
};

pub(crate) type TestResult = Result<(), Box<dyn std::error::Error + Send + Sync>>;

pub(crate) const ADMIN_PASSWORD: &str = "correct horse battery staple";

pub(crate) const PASSWORD: &str = "a quiet harbour at dawn";

#[derive(Default)]
pub(crate) struct Mailbox(pub(crate) Mutex<Vec<LinkMail>>);

impl MailSink for Mailbox {
    fn deliver(&self, mail: LinkMail) {
        self.0.lock().unwrap().push(mail);
    }
}

pub(crate) struct Harness {
    pub(crate) pool: PgPool,
    pub(crate) identity: Identity,
    pub(crate) catalog: Catalog,
    pub(crate) media: MediaStore,
    pub(crate) mail: Arc<Mailbox>,
    pub(crate) admin: ExecutionContext,
}

pub(crate) fn anonymous() -> ExecutionContext {
    ExecutionContext::new(
        RequestId::generate(),
        CorrelationId::generate(),
        None,
        Actor::Anonymous,
    )
}

pub(crate) async fn login(identity: &Identity, who: &str, password: &str) -> ExecutionContext {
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

pub(crate) async fn harness(pool: PgPool) -> Harness {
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
    pub(crate) async fn staff(&self, name: &str, codes: &[&str]) -> ExecutionContext {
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

    pub(crate) async fn create(&self, slug: &str) -> ProductView {
        self.catalog
            .create_product(&self.admin, &input(slug), None)
            .await
            .unwrap()
    }

    pub(crate) async fn upload(&self, product: &ProductView, alt: &str) -> ProductView {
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

    pub(crate) async fn transition(
        &self,
        product: &ProductView,
        transition: Transition,
    ) -> ProductView {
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

    pub(crate) async fn count(&self, sql: &'static str, id: uuid::Uuid) -> i64 {
        sqlx::query_scalar(sql)
            .bind(id)
            .fetch_one(&self.pool)
            .await
            .unwrap()
    }
}

pub(crate) fn input(slug: &str) -> ProductInput<'_> {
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

pub(crate) fn photo() -> Bytes {
    let image = RgbImage::from_pixel(640, 480, Rgb([24, 61, 50]));
    let mut buffer = Vec::new();
    PngEncoder::new(&mut buffer)
        .write_image(image.as_raw(), 640, 480, image::ExtendedColorType::Rgb8)
        .unwrap();
    Bytes::from(buffer)
}

pub(crate) fn public() -> ProductFilter<'static> {
    ProductFilter::default()
}

pub(crate) fn refused<T>(result: Result<T, ApplicationError>) {
    assert_eq!(
        result.map(|_| ()).unwrap_err(),
        ApplicationError::PermissionDenied
    );
}

pub(crate) async fn stored(media: &MediaStore) -> usize {
    use futures_util::StreamExt;
    media.objects().count().await
}
