//! Browser and native authentication over the real gRPC listener, against
//! PostgreSQL. gRPC-Web calls go over HTTP/1.1 like a browser's; native calls
//! use HTTP/2.

use hyper_util::{client::legacy::Client, rt::TokioExecutor};
use sqlx::PgPool;
use std::{sync::Arc, time::Duration};
use tokio::{net::TcpListener, sync::oneshot};
use tonic::{Code, Request, Response, Status, transport::Endpoint};
use tonic_web::GrpcWebClientLayer;
use tower::Layer;
use vietstar_identity::{
    GlobalScopeOnly, Identity, IdentityConfig,
    mail::DisabledMail,
    maintenance::{self, AdminAccount},
    password::{HashingConfig, PasswordHasher},
};
use vietstar_shared_kernel::{Actor, CorrelationId, ExecutionContext, RequestId};
use vietstar_transport_grpc::{
    Authenticator, CookieMode, ServeOptions, WebSecurity,
    identity::v1::{
        ChangePasswordRequest, GetCurrentUserRequest, ListSessionsRequest, ListUsersRequest,
        LoginRequest, LogoutRequest, NativeLoginRequest, auth_service_client::AuthServiceClient,
        session_service_client::SessionServiceClient, user_service_client::UserServiceClient,
    },
    serve_with,
};

type TestResult = Result<(), Box<dyn std::error::Error + Send + Sync>>;

const ORIGIN: &str = "http://localhost:5173";
const ADMIN: &str = "root.admin";
const PASSWORD: &str = "correct horse battery staple";

struct Server {
    address: String,
    shutdown: Option<oneshot::Sender<()>>,
    task: tokio::task::JoinHandle<Result<(), Box<dyn std::error::Error + Send + Sync>>>,
}

impl Server {
    async fn start(pool: PgPool) -> Result<Self, Box<dyn std::error::Error + Send + Sync>> {
        let hasher = Arc::new(PasswordHasher::new(HashingConfig::default())?);
        let context = ExecutionContext::new(
            RequestId::generate(),
            CorrelationId::generate(),
            None,
            Actor::Anonymous,
        );
        maintenance::bootstrap_admin(
            &pool,
            &hasher,
            &context,
            AdminAccount {
                username: ADMIN,
                email: "root@example.vn",
                display_name: "Root Administrator",
            },
            PASSWORD,
        )
        .await?;
        let identity = Identity::new(
            pool,
            hasher,
            IdentityConfig::default(),
            Arc::new(DisabledMail),
            Arc::new(GlobalScopeOnly),
        )?;
        let web = WebSecurity::new(vec![ORIGIN.to_owned()], CookieMode::Secure, vec![])?;
        let listener = TcpListener::bind("127.0.0.1:0").await?;
        let address = format!("http://{}", listener.local_addr()?);
        let (shutdown, stop) = oneshot::channel();
        let task = tokio::spawn(serve_with(
            listener,
            ServeOptions {
                reflection: false,
                identity: Some(Authenticator::new(Arc::new(identity), web)),
                catalog: None,
            },
            async {
                let _ = stop.await;
            },
        ));
        Ok(Self {
            address,
            shutdown: Some(shutdown),
            task,
        })
    }

    async fn stop(mut self) -> TestResult {
        if let Some(shutdown) = self.shutdown.take() {
            let _ = shutdown.send(());
        }
        tokio::time::timeout(Duration::from_secs(5), self.task).await???;
        Ok(())
    }

    fn web(&self) -> WebChannel {
        let http = Client::builder(TokioExecutor::new()).build_http();
        WebChannel {
            service: GrpcWebClientLayer::new().layer(http),
            origin: self.address.parse().expect("server URI"),
        }
    }

    async fn native(&self) -> Result<tonic::transport::Channel, tonic::transport::Error> {
        Endpoint::from_shared(self.address.clone())?
            .timeout(Duration::from_secs(10))
            .connect()
            .await
    }
}

type WebService = tonic_web::GrpcWebClientService<
    Client<
        hyper_util::client::legacy::connect::HttpConnector,
        tonic_web::GrpcWebCall<tonic::body::Body>,
    >,
>;

struct WebChannel {
    service: WebService,
    origin: http::Uri,
}

impl WebChannel {
    fn auth(&self) -> AuthServiceClient<WebService> {
        AuthServiceClient::with_origin(self.service.clone(), self.origin.clone())
    }

    fn sessions(&self) -> SessionServiceClient<WebService> {
        SessionServiceClient::with_origin(self.service.clone(), self.origin.clone())
    }
}

/// Builds a request with the given headers, as a browser or attacker would send them.
fn request<T>(body: T, headers: &[(&'static str, &str)]) -> Request<T> {
    let mut request = Request::new(body);
    for (name, value) in headers {
        request
            .metadata_mut()
            .append(*name, value.parse().expect("ASCII header"));
    }
    request
}

fn code<T: std::fmt::Debug>(result: Result<T, Status>) -> Code {
    result.expect_err("the call must fail").code()
}

fn set_cookie<T>(response: &Response<T>) -> String {
    response
        .metadata()
        .get("set-cookie")
        .expect("Set-Cookie")
        .to_str()
        .unwrap()
        .to_owned()
}

fn login_body() -> LoginRequest {
    LoginRequest {
        identifier: ADMIN.into(),
        password: PASSWORD.into(),
    }
}

#[sqlx::test(migrations = "../database/migrations")]
async fn browser_sessions_require_cookie_origin_and_csrf(pool: PgPool) -> TestResult {
    let server = Server::start(pool.clone()).await?;
    let web = server.web();
    let mut auth = web.auth();

    // Login itself is protected against cross-site requests.
    assert_eq!(
        code(auth.login(request(login_body(), &[])).await),
        Code::PermissionDenied
    );
    assert_eq!(
        code(
            auth.login(request(login_body(), &[("origin", "http://evil.example")]))
                .await
        ),
        Code::PermissionDenied
    );
    let response = auth
        .login(request(login_body(), &[("origin", ORIGIN)]))
        .await?;
    let header = set_cookie(&response);
    for attribute in ["HttpOnly", "Secure", "SameSite=Lax", "Path=/"] {
        assert!(header.contains(attribute), "{header}");
    }
    assert!(header.starts_with("__Host-vietstar_session=") && !header.contains("Domain"));
    let pair = header.split(';').next().unwrap().to_owned();
    let token = pair.split_once('=').unwrap().1.to_owned();
    let csrf = response.into_inner().csrf_token;
    assert!(!csrf.is_empty() && csrf != token);

    // The session token is usable only as a cookie, from a trusted origin.
    let current = auth
        .get_current_user(request(
            GetCurrentUserRequest {},
            &[("origin", ORIGIN), ("cookie", &pair)],
        ))
        .await?
        .into_inner();
    assert_eq!(current.csrf_token, csrf);
    assert_eq!(current.user.unwrap().username, ADMIN);
    // The browser learns the session lifetime, relative to the response, so it
    // can notice expiry without polling.
    let lifetime = current.session.expect("session lifetime");
    let defaults = IdentityConfig::default().sessions;
    let idle = lifetime.idle_timeout.expect("idle timeout");
    assert_eq!(std::time::Duration::try_from(idle)?, defaults.idle_timeout);
    let remaining = std::time::Duration::try_from(lifetime.absolute_remaining.expect("remaining"))?;
    assert!(remaining > defaults.absolute_timeout - std::time::Duration::from_secs(60));
    assert!(remaining <= defaults.absolute_timeout);
    assert_eq!(
        code(
            auth.get_current_user(request(GetCurrentUserRequest {}, &[("cookie", &pair)]))
                .await
        ),
        Code::PermissionDenied
    );
    let mut sessions = web.sessions();
    for headers in [
        vec![("origin", ORIGIN), ("cookie", pair.as_str())],
        vec![
            ("origin", ORIGIN),
            ("cookie", pair.as_str()),
            ("x-vietstar-csrf", "forged"),
        ],
        vec![
            ("origin", "http://evil.example"),
            ("cookie", pair.as_str()),
            ("x-vietstar-csrf", csrf.as_str()),
        ],
    ] {
        assert_eq!(
            code(
                sessions
                    .list_sessions(request(ListSessionsRequest {}, &headers))
                    .await
            ),
            Code::PermissionDenied
        );
    }
    let trusted = [
        ("origin", ORIGIN),
        ("cookie", pair.as_str()),
        ("x-vietstar-csrf", csrf.as_str()),
    ];
    assert_eq!(
        sessions
            .list_sessions(request(ListSessionsRequest {}, &trusted))
            .await?
            .into_inner()
            .sessions
            .len(),
        1
    );

    // Ambiguous or misplaced credentials are rejected.
    let bearer = format!("Bearer {token}");
    let mut both = trusted.to_vec();
    both.push(("authorization", &bearer));
    assert_eq!(
        code(
            sessions
                .list_sessions(request(ListSessionsRequest {}, &both))
                .await
        ),
        Code::Unauthenticated
    );
    let native = server.native().await?;
    assert_eq!(
        code(
            AuthServiceClient::new(native.clone())
                .get_current_user(request(
                    GetCurrentUserRequest {},
                    &[("authorization", &bearer)]
                ))
                .await
        ),
        Code::Unauthenticated,
        "a browser session cannot be replayed as a bearer token"
    );
    assert_eq!(
        code(
            AuthServiceClient::new(native.clone())
                .login(login_body())
                .await
        ),
        Code::FailedPrecondition,
        "cookie login is gRPC-Web only"
    );

    // A cookie presented at login is replaced, never promoted (fixation).
    let second = auth
        .login(request(
            login_body(),
            &[("origin", ORIGIN), ("cookie", &pair)],
        ))
        .await?;
    let second_pair = set_cookie(&second).split(';').next().unwrap().to_owned();
    let second_csrf = second.into_inner().csrf_token;
    assert_ne!(second_pair, pair);
    assert_eq!(
        code(
            sessions
                .list_sessions(request(ListSessionsRequest {}, &trusted))
                .await
        ),
        Code::Unauthenticated
    );

    // Logout clears the cookie and ends the session.
    let current = [
        ("origin", ORIGIN),
        ("cookie", second_pair.as_str()),
        ("x-vietstar-csrf", second_csrf.as_str()),
    ];
    let logout = auth.logout(request(LogoutRequest {}, &current)).await?;
    assert!(set_cookie(&logout).contains("Max-Age=0"));
    assert_eq!(
        code(
            sessions
                .list_sessions(request(ListSessionsRequest {}, &current))
                .await
        ),
        Code::Unauthenticated
    );
    drop(native);
    server.stop().await
}

#[sqlx::test(migrations = "../database/migrations")]
async fn native_sessions_accept_bearer_tokens_only(pool: PgPool) -> TestResult {
    let server = Server::start(pool).await?;
    let channel = server.native().await?;
    let mut auth = AuthServiceClient::new(channel.clone());
    assert_eq!(
        code(
            server
                .web()
                .auth()
                .native_login(request(
                    NativeLoginRequest {
                        identifier: ADMIN.into(),
                        password: PASSWORD.into(),
                    },
                    &[("origin", ORIGIN)],
                ))
                .await
        ),
        Code::FailedPrecondition,
        "browsers never receive a bearer token"
    );
    let response = auth
        .native_login(NativeLoginRequest {
            identifier: ADMIN.into(),
            password: PASSWORD.into(),
        })
        .await?;
    assert!(response.metadata().get("set-cookie").is_none());
    let token = response.into_inner().session_token;
    assert_eq!(token.len(), 43);
    let bearer = format!("Bearer {token}");

    let current = auth
        .get_current_user(request(
            GetCurrentUserRequest {},
            &[("authorization", &bearer)],
        ))
        .await?
        .into_inner();
    assert!(current.csrf_token.is_empty());
    assert!(!current.permissions.is_empty());
    let users = UserServiceClient::new(channel.clone())
        .list_users(request(
            ListUsersRequest::default(),
            &[("authorization", &bearer)],
        ))
        .await?;
    assert_eq!(users.into_inner().users.len(), 1);

    let cookie = format!("__Host-vietstar_session={token}");
    for headers in [
        vec![],
        vec![("cookie", cookie.as_str())],
        vec![
            ("cookie", cookie.as_str()),
            ("authorization", bearer.as_str()),
        ],
        vec![("authorization", "Basic cm9vdDpwYXNzd29yZA==")],
        vec![("authorization", "Bearer not-a-token")],
    ] {
        assert_eq!(
            code(
                auth.get_current_user(request(GetCurrentUserRequest {}, &headers))
                    .await
            ),
            Code::Unauthenticated,
            "{headers:?}"
        );
    }
    assert_eq!(
        code(
            server
                .web()
                .auth()
                .get_current_user(request(
                    GetCurrentUserRequest {},
                    &[("origin", ORIGIN), ("authorization", &bearer)]
                ))
                .await
        ),
        Code::Unauthenticated,
        "bearer tokens are refused on gRPC-Web"
    );

    // Changing the password rotates the native token.
    let rotated = auth
        .change_password(request(
            ChangePasswordRequest {
                current_password: PASSWORD.into(),
                new_password: "lanterns over the river".into(),
            },
            &[("authorization", &bearer)],
        ))
        .await?
        .into_inner()
        .session_token;
    assert_eq!(
        code(
            auth.get_current_user(request(
                GetCurrentUserRequest {},
                &[("authorization", &bearer)]
            ))
            .await
        ),
        Code::Unauthenticated
    );
    let rotated = format!("Bearer {rotated}");
    assert!(
        auth.get_current_user(request(
            GetCurrentUserRequest {},
            &[("authorization", &rotated)]
        ))
        .await
        .is_ok()
    );
    drop(auth);
    drop(channel);
    server.stop().await
}
