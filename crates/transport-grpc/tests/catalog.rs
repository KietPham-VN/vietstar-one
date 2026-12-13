//! Catalog authorization over the real gRPC listener, against PostgreSQL:
//! anonymous visitors, staff with partial permissions, and a revoked grant,
//! each sending actual API requests. Photographs go to an in-memory store.

use object_store::memory::InMemory;
use sqlx::PgPool;
use std::{
    sync::{Arc, Mutex},
    time::Duration,
};
use tokio::{net::TcpListener, sync::oneshot};
use tonic::{Code, Request, Status, transport::Endpoint};
use vietstar_catalog::{Catalog, CatalogConfig, media::MediaStore};
use vietstar_identity::{
    GlobalScopeOnly, Identity, IdentityConfig, NewUser,
    domain::Scope,
    mail::{LinkMail, LinkPurpose, MailSink},
    maintenance::{self, AdminAccount},
    password::{HashingConfig, PasswordHasher},
};
use vietstar_shared_kernel::{Actor, CorrelationId, ExecutionContext, PrincipalId, RequestId};
use vietstar_transport_grpc::{
    Authenticator, CookieMode, ServeOptions, WebSecurity,
    catalog::v1::{
        ArchiveProductRequest, CreateProductRequest, GetProductRequest, GetPublishedProductRequest,
        ListProductsRequest, ListPublishedProductsRequest, Product, ProductCategory,
        ProductCondition, ProductFields, PublishProductRequest, UpdateProductRequest,
        UploadProductImageRequest, product_service_client::ProductServiceClient,
        public_catalog_service_client::PublicCatalogServiceClient,
    },
    identity::v1::{NativeLoginRequest, auth_service_client::AuthServiceClient},
    serve_with,
};

type TestResult = Result<(), Box<dyn std::error::Error + Send + Sync>>;
type Channel = tonic::transport::Channel;

const ADMIN: &str = "root.admin";
const ADMIN_PASSWORD: &str = "correct horse battery staple";
const PASSWORD: &str = "a quiet harbour at dawn";

#[derive(Default)]
struct Mailbox(Mutex<Vec<LinkMail>>);

impl MailSink for Mailbox {
    fn deliver(&self, mail: LinkMail) {
        self.0.lock().unwrap().push(mail);
    }
}

fn system() -> ExecutionContext {
    ExecutionContext::new(
        RequestId::generate(),
        CorrelationId::generate(),
        None,
        Actor::Anonymous,
    )
}

struct Stack {
    identity: Arc<Identity>,
    mail: Arc<Mailbox>,
    channel: Channel,
    shutdown: oneshot::Sender<()>,
    task: tokio::task::JoinHandle<Result<(), Box<dyn std::error::Error + Send + Sync>>>,
}

impl Stack {
    async fn start(pool: PgPool) -> Result<Self, Box<dyn std::error::Error + Send + Sync>> {
        let hasher = Arc::new(PasswordHasher::new(HashingConfig {
            iterations: 2,
            ..HashingConfig::default()
        })?);
        maintenance::bootstrap_admin(
            &pool,
            &hasher,
            &system(),
            AdminAccount {
                username: ADMIN,
                email: "root@example.vn",
                display_name: "Root Administrator",
            },
            ADMIN_PASSWORD,
        )
        .await?;
        let mail = Arc::new(Mailbox::default());
        let identity = Arc::new(Identity::new(
            pool.clone(),
            hasher,
            IdentityConfig::default(),
            mail.clone(),
            Arc::new(GlobalScopeOnly),
        )?);
        let catalog = Arc::new(Catalog::new(
            pool,
            MediaStore::new(Arc::new(InMemory::new())),
            CatalogConfig::default(),
        ));
        let web = WebSecurity::new(
            vec!["http://localhost:5173".to_owned()],
            CookieMode::Secure,
            vec![],
        )?;
        let listener = TcpListener::bind("127.0.0.1:0").await?;
        let address = format!("http://{}", listener.local_addr()?);
        let (shutdown, stop) = oneshot::channel();
        let task = tokio::spawn(serve_with(
            listener,
            ServeOptions {
                reflection: false,
                identity: Some(Authenticator::new(identity.clone(), web)),
                catalog: Some(catalog),
            },
            async {
                let _ = stop.await;
            },
        ));
        let channel = Endpoint::from_shared(address)?
            .timeout(Duration::from_secs(20))
            .connect()
            .await?;
        Ok(Self {
            identity,
            mail,
            channel,
            shutdown,
            task,
        })
    }

    async fn stop(self) -> TestResult {
        drop(self.channel);
        let _ = self.shutdown.send(());
        tokio::time::timeout(Duration::from_secs(5), self.task).await???;
        Ok(())
    }

    /// A bearer token from a native login over the API.
    async fn token(&self, who: &str, password: &str) -> Result<String, Status> {
        let response = AuthServiceClient::new(self.channel.clone())
            .native_login(NativeLoginRequest {
                identifier: who.into(),
                password: password.into(),
            })
            .await?;
        Ok(format!("Bearer {}", response.into_inner().session_token))
    }

    /// An activated user holding `codes` through a role; returns the user ID.
    async fn staff(&self, admin: &ExecutionContext, name: &str, codes: &[&str]) -> String {
        let user = self
            .identity
            .create_user(
                admin,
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
            .activate_account(&system(), token.expose(), PASSWORD)
            .await
            .unwrap();
        let codes: Vec<String> = codes.iter().map(|code| (*code).to_owned()).collect();
        let role = self
            .identity
            .create_role(admin, &format!("Role {name}"), "", &codes, None)
            .await
            .unwrap();
        self.identity
            .assign_role(
                admin,
                &user.id.to_string(),
                &role.id.to_string(),
                Scope::Global,
                None,
            )
            .await
            .unwrap();
        user.id.to_string()
    }

    fn products(&self) -> ProductServiceClient<Channel> {
        ProductServiceClient::new(self.channel.clone())
    }

    fn public(&self) -> PublicCatalogServiceClient<Channel> {
        PublicCatalogServiceClient::new(self.channel.clone())
    }
}

fn authorized<T>(body: T, bearer: &str) -> Request<T> {
    let mut request = Request::new(body);
    request
        .metadata_mut()
        .insert("authorization", bearer.parse().expect("ASCII token"));
    request
}

fn code<T: std::fmt::Debug>(result: Result<T, Status>) -> Code {
    result.expect_err("the call must fail").code()
}

fn fields(slug: &str) -> ProductFields {
    ProductFields {
        slug: slug.into(),
        name: "Máy xay cà phê Mahlkönig EK43".into(),
        brand: "Mahlkönig".into(),
        model: "EK43".into(),
        category: ProductCategory::Grinder.into(),
        condition: ProductCondition::Used.into(),
        summary: "Đã bảo dưỡng.".into(),
        description: String::new(),
        specifications: vec![],
        price_vnd: Some(45_000_000),
    }
}

fn png() -> Vec<u8> {
    use image::{ImageEncoder, Rgb, RgbImage, codecs::png::PngEncoder};
    let image = RgbImage::from_pixel(400, 300, Rgb([24, 61, 50]));
    let mut buffer = Vec::new();
    PngEncoder::new(&mut buffer)
        .write_image(image.as_raw(), 400, 300, image::ExtendedColorType::Rgb8)
        .unwrap();
    buffer
}

async fn admin_context(identity: &Identity) -> ExecutionContext {
    use vietstar_identity::{
        LoginInput,
        session::{ClientInfo, SessionKind},
    };
    let outcome = identity
        .login(
            &system(),
            LoginInput {
                identifier: ADMIN,
                password: ADMIN_PASSWORD,
                kind: SessionKind::Native,
                client: &ClientInfo {
                    user_agent: "catalog-transport-tests".into(),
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

#[sqlx::test(migrations = "../database/migrations")]
async fn catalog_permissions_are_enforced_on_every_request(pool: PgPool) -> TestResult {
    let stack = Stack::start(pool).await?;
    let admin = stack.token(ADMIN, ADMIN_PASSWORD).await?;
    let admin_context = admin_context(&stack.identity).await;
    let writer_id = stack
        .staff(
            &admin_context,
            "catalog.writer",
            &["catalog.products.read", "catalog.products.update"],
        )
        .await;
    let writer = stack.token("catalog.writer", PASSWORD).await?;

    // Anonymous visitors read the public catalog only.
    assert!(
        stack
            .public()
            .list_published_products(ListPublishedProductsRequest::default())
            .await?
            .into_inner()
            .products
            .is_empty()
    );
    assert_eq!(
        code(
            stack
                .products()
                .list_products(ListProductsRequest::default())
                .await
        ),
        Code::Unauthenticated
    );

    // The administrator creates, photographs and publishes a product.
    let mut products = stack.products();
    let created = products
        .create_product(authorized(
            CreateProductRequest {
                fields: Some(fields("mahlkonig-ek43")),
                idempotency_key: String::new(),
            },
            &admin,
        ))
        .await?
        .into_inner()
        .product
        .unwrap();
    let uploaded = products
        .upload_product_image(authorized(
            UploadProductImageRequest {
                product_id: created.id.clone(),
                expected_version: created.version,
                content: png(),
                alt_text: "Mặt trước".into(),
                idempotency_key: String::new(),
            },
            &admin,
        ))
        .await?
        .into_inner();
    let draft = uploaded.product.unwrap();
    let live: Product = products
        .publish_product(authorized(
            PublishProductRequest {
                product_id: draft.id.clone(),
                expected_version: draft.version,
            },
            &admin,
        ))
        .await?
        .into_inner()
        .product
        .unwrap();

    // Visitors find it without accents and fetch it by slug.
    let found = stack
        .public()
        .list_published_products(ListPublishedProductsRequest {
            search: "may xay mahlkonig".into(),
            ..ListPublishedProductsRequest::default()
        })
        .await?
        .into_inner()
        .products;
    assert_eq!(found.len(), 1);

    // The writer may read and edit details, but not change a live product,
    // and not manage photographs at all.
    let update = |version: i64| {
        authorized(
            UpdateProductRequest {
                product_id: live.id.clone(),
                expected_version: version,
                fields: Some(fields("mahlkonig-ek43")),
            },
            &writer,
        )
    };
    assert!(
        products
            .get_product(authorized(
                GetProductRequest {
                    product_id: live.id.clone()
                },
                &writer
            ))
            .await
            .is_ok()
    );
    assert_eq!(
        code(products.update_product(update(live.version)).await),
        Code::PermissionDenied
    );
    assert_eq!(
        code(
            products
                .upload_product_image(authorized(
                    UploadProductImageRequest {
                        product_id: live.id.clone(),
                        expected_version: live.version,
                        content: png(),
                        alt_text: String::new(),
                        idempotency_key: String::new(),
                    },
                    &writer,
                ))
                .await
        ),
        Code::PermissionDenied
    );

    // A direct grant of catalog.products.publish allows the change; revoking
    // it denies the very next request.
    let grant = stack
        .identity
        .grant_permission(
            &admin_context,
            &writer_id,
            "catalog.products.publish",
            Scope::Global,
            None,
        )
        .await?;
    let changed = products
        .update_product(update(live.version))
        .await?
        .into_inner()
        .product
        .unwrap();
    stack
        .identity
        .revoke_permission(&admin_context, &grant.id.to_string())
        .await?;
    assert_eq!(
        code(products.update_product(update(changed.version)).await),
        Code::PermissionDenied
    );

    // Archived products leave the public catalog.
    products
        .archive_product(authorized(
            ArchiveProductRequest {
                product_id: changed.id.clone(),
                expected_version: changed.version,
            },
            &admin,
        ))
        .await?;
    assert_eq!(
        code(
            stack
                .public()
                .get_published_product(GetPublishedProductRequest {
                    slug: "mahlkonig-ek43".into()
                })
                .await
        ),
        Code::NotFound
    );
    drop(products);
    stack.stop().await
}

/// Audit defect D1: the upload's 11 MiB limit no longer applies to the rest
/// of the service, and upload bodies need an authenticated session before
/// they are read.
#[sqlx::test(migrations = "../database/migrations")]
async fn oversized_and_unauthenticated_bodies_are_refused_before_decoding(
    pool: PgPool,
) -> TestResult {
    let stack = Stack::start(pool).await?;
    let admin = stack.token(ADMIN, ADMIN_PASSWORD).await?;
    let mut products = stack.products();

    // A forged token cannot send an upload body.
    let forged = products
        .upload_product_image(authorized(
            UploadProductImageRequest {
                product_id: "01900000-0000-7000-8000-000000000001".into(),
                expected_version: 1,
                content: vec![0; 10 * 1024 * 1024],
                alt_text: String::new(),
                idempotency_key: String::new(),
            },
            "Bearer forged-token",
        ))
        .await;
    assert_eq!(code(forged), Code::Unauthenticated);

    // Other methods of the upload's service accept 256 KiB, not 11 MiB,
    // even for an administrator.
    let oversized = products
        .create_product(authorized(
            CreateProductRequest {
                fields: Some(fields("oversized")),
                idempotency_key: "k".repeat(300 * 1024),
            },
            &admin,
        ))
        .await;
    assert_eq!(code(oversized), Code::ResourceExhausted);

    // A real product with the largest text the catalog accepts still fits.
    let mut largest = fields("largest");
    largest.description = "a".repeat(10_000);
    let created = products
        .create_product(authorized(
            CreateProductRequest {
                fields: Some(largest),
                idempotency_key: String::new(),
            },
            &admin,
        ))
        .await?
        .into_inner()
        .product
        .unwrap();
    // And an authenticated upload near the 10 MiB file limit is admitted
    // (the catalog then rejects the bytes as not an image).
    let upload = products
        .upload_product_image(authorized(
            UploadProductImageRequest {
                product_id: created.id,
                expected_version: created.version,
                content: vec![0xFF; 10 * 1024 * 1024 - 1],
                alt_text: String::new(),
                idempotency_key: String::new(),
            },
            &admin,
        ))
        .await;
    assert_eq!(code(upload), Code::InvalidArgument);
    stack.stop().await
}
