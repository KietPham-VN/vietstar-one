//! Authentication of gRPC and gRPC-Web requests.
//!
//! Browsers authenticate with an HttpOnly session cookie over gRPC-Web only.
//! Native clients authenticate with a bearer token over native gRPC only. A
//! request carrying both kinds of credential, or the wrong kind for its
//! transport, is rejected. Cookie-authenticated requests must come from a
//! trusted Origin and, except for reading the current user, carry the CSRF
//! token bound to the session.

use crate::application_status;
use ipnet::IpNet;
use std::{
    fmt,
    future::Future,
    net::{IpAddr, SocketAddr},
    pin::Pin,
    sync::Arc,
    task::{Context, Poll},
    time::Duration,
};
use tonic::{
    Request, Status,
    metadata::{MetadataMap, MetadataValue},
};
use uuid::Uuid;
use vietstar_application::ApplicationError;
use vietstar_identity::{
    Identity,
    secret::SecretToken,
    session::{self, ClientInfo, SessionKind},
};
use vietstar_shared_kernel::{Actor, CorrelationId, ExecutionContext, RequestId};

pub const SECURE_COOKIE: &str = "__Host-vietstar_session";
pub const DEVELOPMENT_COOKIE: &str = "vietstar_session";
pub const CSRF_HEADER: &str = "x-vietstar-csrf";

/// Which wire protocol carried a request, recorded before gRPC-Web is
/// translated so services can tell browser requests from native ones.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Transport {
    Web,
    Native,
}

#[derive(Debug, Clone, Copy)]
pub struct TransportMarkerLayer;

impl<S> tower::Layer<S> for TransportMarkerLayer {
    type Service = TransportMarker<S>;

    fn layer(&self, inner: S) -> Self::Service {
        TransportMarker(inner)
    }
}

#[derive(Debug, Clone)]
pub struct TransportMarker<S>(S);

/// Why a request was refused before reaching any service.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Refusal {
    /// Neither gRPC nor gRPC-Web: HTTP 415, as the gRPC protocol specifies.
    NotGrpc,
    /// Native gRPC carrying browser headers. Browsers can only speak gRPC-Web,
    /// so such a request was forged or relayed from a browser context, and it
    /// must not reach the transport that accepts bearer tokens.
    BrowserHeaders,
}

/// gRPC-Web is `application/grpc-web*`; native gRPC is exactly
/// `application/grpc`, optionally with `+codec` or parameters. Anything else
/// is refused rather than treated as native.
fn classify(headers: &http::HeaderMap) -> Result<Transport, Refusal> {
    let content_type = headers
        .get(http::header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .unwrap_or_default();
    if content_type.starts_with("application/grpc-web") {
        return Ok(Transport::Web);
    }
    let native = content_type
        .strip_prefix("application/grpc")
        .is_some_and(|rest| rest.is_empty() || rest.starts_with(['+', ';']));
    if !native {
        return Err(Refusal::NotGrpc);
    }
    let cross_context = headers
        .get_all("sec-fetch-site")
        .iter()
        .any(|value| value != "none");
    if headers.contains_key(http::header::ORIGIN) || cross_context {
        return Err(Refusal::BrowserHeaders);
    }
    Ok(Transport::Native)
}

fn refusal<B: Default>(refusal: Refusal) -> http::Response<B> {
    match refusal {
        Refusal::NotGrpc => {
            let mut response = http::Response::new(B::default());
            *response.status_mut() = http::StatusCode::UNSUPPORTED_MEDIA_TYPE;
            response
        }
        Refusal::BrowserHeaders => {
            Status::permission_denied("browser requests must use gRPC-Web").into_http()
        }
    }
}

type BoxFuture<T> = Pin<Box<dyn Future<Output = T> + Send>>;

impl<S, B, ResBody> tower::Service<http::Request<B>> for TransportMarker<S>
where
    S: tower::Service<http::Request<B>, Response = http::Response<ResBody>>,
    S::Future: Send + 'static,
    S::Error: Send + 'static,
    ResBody: Default + Send + 'static,
{
    type Response = S::Response;
    type Error = S::Error;
    type Future = BoxFuture<Result<S::Response, S::Error>>;

    fn poll_ready(&mut self, cx: &mut Context<'_>) -> Poll<Result<(), Self::Error>> {
        self.0.poll_ready(cx)
    }

    fn call(&mut self, mut request: http::Request<B>) -> Self::Future {
        match classify(request.headers()) {
            Ok(transport) => {
                request.extensions_mut().insert(transport);
                Box::pin(self.0.call(request))
            }
            Err(refused) => {
                tracing::debug!(?refused, "request refused by the transport marker");
                Box::pin(std::future::ready(Ok(refusal(refused))))
            }
        }
    }
}

/// Browser cookie policy.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CookieMode {
    /// `__Host-vietstar_session`: Secure, HttpOnly, SameSite=Lax, Path=/, no Domain.
    Secure,
    /// `vietstar_session` without `Secure`, for browsers that refuse Secure
    /// cookies on plain-HTTP loopback. Development only: refused unless every
    /// trusted origin is plain-HTTP loopback and the listener is loopback.
    InsecureLoopbackDevelopment,
}

#[derive(Debug)]
pub struct WebSecurityError(&'static str);

impl fmt::Display for WebSecurityError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.0)
    }
}

impl std::error::Error for WebSecurityError {}

#[derive(Debug, Clone)]
pub struct WebSecurity {
    trusted_origins: Vec<String>,
    cookie: CookieMode,
    trusted_proxies: Vec<IpNet>,
}

impl WebSecurity {
    /// Origins are exact `scheme://host[:port]` values; wildcards are refused.
    pub fn new(
        trusted_origins: Vec<String>,
        cookie: CookieMode,
        trusted_proxies: Vec<IpNet>,
    ) -> Result<Self, WebSecurityError> {
        if trusted_origins.is_empty() {
            return Err(WebSecurityError("at least one trusted origin is required"));
        }
        for origin in &trusted_origins {
            let Some((scheme, authority)) = origin.split_once("://") else {
                return Err(WebSecurityError(
                    "trusted origins must be scheme://host[:port]",
                ));
            };
            let valid = matches!(scheme, "http" | "https")
                && !authority.is_empty()
                && !authority.contains(['/', '*', '?', '#', '@', ' '])
                && origin.to_ascii_lowercase() == *origin;
            if !valid {
                return Err(WebSecurityError(
                    "trusted origins must be lowercase scheme://host[:port] without wildcards",
                ));
            }
            if scheme == "http" && !is_loopback_authority(authority) {
                return Err(WebSecurityError(
                    "plain-HTTP trusted origins must be loopback",
                ));
            }
            if cookie == CookieMode::InsecureLoopbackDevelopment && scheme != "http" {
                return Err(WebSecurityError(
                    "insecure development cookies require only plain-HTTP loopback origins",
                ));
            }
        }
        Ok(Self {
            trusted_origins,
            cookie,
            trusted_proxies,
        })
    }

    /// The peer address, or the client named by a trusted reverse proxy.
    /// X-Forwarded-For is read only when the direct peer is a configured proxy,
    /// taking the rightmost address that is not itself a trusted proxy; any
    /// other peer is the client, whatever it claims. Unparseable entries end
    /// the walk, so a malformed hop cannot hide the address before it.
    pub(crate) fn client_address<'a>(
        &self,
        peer: Option<IpAddr>,
        forwarded: impl Iterator<Item = &'a str>,
    ) -> Option<IpAddr> {
        let trusted = |ip: &IpAddr| self.trusted_proxies.iter().any(|net| net.contains(ip));
        let peer = peer?;
        if !trusted(&peer) {
            return Some(peer);
        }
        let hops: Vec<&str> = forwarded.flat_map(|value| value.split(',')).collect();
        for hop in hops.iter().rev() {
            match hop.trim().parse::<IpAddr>() {
                Ok(ip) if trusted(&ip) => continue,
                Ok(ip) => return Some(ip),
                Err(_) => break,
            }
        }
        Some(peer)
    }

    pub fn cookie_mode(&self) -> CookieMode {
        self.cookie
    }

    /// Refuses settings a production deployment must not use: development
    /// cookies, and trusted origins that are not https on a public host.
    pub fn require_production(&self) -> Result<(), WebSecurityError> {
        if self.cookie != CookieMode::Secure {
            return Err(WebSecurityError(
                "production requires Secure session cookies",
            ));
        }
        for origin in &self.trusted_origins {
            let Some(authority) = origin.strip_prefix("https://") else {
                return Err(WebSecurityError("production trusted origins must be https"));
            };
            if is_loopback_authority(authority) || host(authority).ends_with(".localhost") {
                return Err(WebSecurityError(
                    "production trusted origins must not be loopback hosts",
                ));
            }
        }
        Ok(())
    }

    /// Whether any trusted origin is served from beyond this machine, which
    /// usually means requests arrive through a reverse proxy.
    pub fn has_remote_origin(&self) -> bool {
        self.trusted_origins.iter().any(|origin| {
            origin
                .split_once("://")
                .is_some_and(|(_, authority)| !is_loopback_authority(authority))
        })
    }

    fn cookie_name(&self) -> &'static str {
        match self.cookie {
            CookieMode::Secure => SECURE_COOKIE,
            CookieMode::InsecureLoopbackDevelopment => DEVELOPMENT_COOKIE,
        }
    }

    pub fn session_cookie(&self, token: &SecretToken, lifetime: Duration) -> String {
        format!(
            "{}={}; {}",
            self.cookie_name(),
            token.expose(),
            self.attributes(lifetime.as_secs())
        )
    }

    pub fn clear_cookie(&self) -> String {
        format!("{}=; {}", self.cookie_name(), self.attributes(0))
    }

    /// SameSite=Lax rather than Strict: links into the application from email
    /// or chat keep the user signed in, while cross-site POSTs (every RPC)
    /// still carry no cookie. CSRF tokens and Origin checks do not rely on it.
    fn attributes(&self, max_age: u64) -> String {
        let secure = match self.cookie {
            CookieMode::Secure => "; Secure",
            CookieMode::InsecureLoopbackDevelopment => "",
        };
        format!("Max-Age={max_age}; Path=/; HttpOnly; SameSite=Lax{secure}")
    }
}

fn host(authority: &str) -> &str {
    if let Some(bracketed) = authority.strip_prefix('[') {
        bracketed.split(']').next().unwrap_or_default()
    } else {
        authority.split(':').next().unwrap_or_default()
    }
}

fn is_loopback_authority(authority: &str) -> bool {
    let host = host(authority);
    host == "localhost" || host.parse::<IpAddr>().is_ok_and(|ip| ip.is_loopback())
}

/// Whether a cookie-authenticated call needs the CSRF header.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Csrf {
    Required,
    /// Reads that return the CSRF token itself; Origin is still enforced.
    Exempt,
}

pub(crate) struct Caller {
    pub context: ExecutionContext,
    pub transport: Transport,
    pub token: SecretToken,
    pub client: ClientInfo,
}

pub(crate) struct Anonymous {
    pub context: ExecutionContext,
    pub transport: Transport,
    pub client: ClientInfo,
    /// A session cookie presented with a browser login, revoked on success.
    pub presented_cookie: Option<SecretToken>,
}

#[derive(Clone)]
pub struct Authenticator {
    identity: Arc<Identity>,
    web: Arc<WebSecurity>,
}

fn status(error: ApplicationError) -> Status {
    application_status(error)
}

impl Authenticator {
    pub fn new(identity: Arc<Identity>, web: WebSecurity) -> Self {
        Self {
            identity,
            web: Arc::new(web),
        }
    }

    pub fn identity(&self) -> &Identity {
        &self.identity
    }

    pub fn web(&self) -> &WebSecurity {
        &self.web
    }

    /// For calls made before a session exists. Browser calls must still come
    /// from a trusted Origin.
    pub(crate) fn anonymous<T>(&self, request: &Request<T>) -> Result<Anonymous, Status> {
        let transport = transport(request);
        let metadata = request.metadata();
        if bearer(metadata)?.is_some() && transport == Transport::Web {
            return Err(status(ApplicationError::Unauthenticated));
        }
        let presented_cookie = match transport {
            Transport::Web => {
                self.require_trusted_origin(metadata)?;
                self.cookie(metadata)?
                    .and_then(|value| SecretToken::parse(&value))
            }
            Transport::Native => {
                if self.has_any_session_cookie(metadata) {
                    return Err(status(ApplicationError::Unauthenticated));
                }
                None
            }
        };
        Ok(Anonymous {
            context: context(metadata, Actor::Anonymous),
            transport,
            client: self.client(request),
            presented_cookie,
        })
    }

    /// Authenticates a session for this transport and builds the execution
    /// context. Every failure is `Unauthenticated` except an untrusted Origin
    /// or missing CSRF token, which are `PermissionDenied`.
    pub(crate) async fn caller<T>(
        &self,
        request: &Request<T>,
        csrf: Csrf,
    ) -> Result<Caller, Status> {
        let transport = transport(request);
        let metadata = request.metadata();
        let bearer = bearer(metadata)?;
        let cookie_present = self.has_any_session_cookie(metadata);
        let (raw, kind) = match (transport, bearer, cookie_present) {
            (_, Some(_), true) => return Err(status(ApplicationError::Unauthenticated)),
            (Transport::Web, None, true) => {
                self.require_trusted_origin(metadata)?;
                (self.cookie(metadata)?, SessionKind::Browser)
            }
            (Transport::Native, Some(token), false) => (Some(token), SessionKind::Native),
            _ => return Err(status(ApplicationError::Unauthenticated)),
        };
        let token = raw
            .as_deref()
            .and_then(SecretToken::parse)
            .ok_or_else(|| status(ApplicationError::Unauthenticated))?;
        if kind == SessionKind::Browser && csrf == Csrf::Required {
            let presented = metadata
                .get(CSRF_HEADER)
                .and_then(|value| value.to_str().ok())
                .unwrap_or_default();
            if !token.csrf_matches(presented) {
                return Err(status(ApplicationError::PermissionDenied));
            }
        }
        let session = session::authenticate(
            self.identity.pool(),
            self.identity.session_config(),
            &token,
            kind,
        )
        .await
        .map_err(status)?
        .ok_or_else(|| status(ApplicationError::Unauthenticated))?;
        Ok(Caller {
            context: context(metadata, Actor::Principal(session.user_id))
                .with_session(session.session_id),
            transport,
            token,
            client: self.client(request),
        })
    }

    /// The browser session behind a plain HTTP GET, such as an image request.
    /// No CSRF token is involved because the request changes nothing; the
    /// caller still authorizes what the session may read.
    pub async fn browser_context(&self, headers: &http::HeaderMap) -> Option<ExecutionContext> {
        let metadata = MetadataMap::from_headers(headers.clone());
        let token = SecretToken::parse(&self.cookie(&metadata).ok().flatten()?)?;
        let session = session::authenticate(
            self.identity.pool(),
            self.identity.session_config(),
            &token,
            SessionKind::Browser,
        )
        .await
        .ok()
        .flatten()?;
        Some(context(&metadata, Actor::Principal(session.user_id)).with_session(session.session_id))
    }

    fn require_trusted_origin(&self, metadata: &MetadataMap) -> Result<(), Status> {
        let origin = metadata
            .get("origin")
            .and_then(|value| value.to_str().ok())
            .unwrap_or_default();
        if self
            .web
            .trusted_origins
            .iter()
            .any(|trusted| trusted == origin)
        {
            Ok(())
        } else {
            Err(status(ApplicationError::PermissionDenied))
        }
    }

    /// The session cookie value. Duplicate session cookies are ambiguous and rejected.
    fn cookie(&self, metadata: &MetadataMap) -> Result<Option<String>, Status> {
        let values = cookie_values(metadata, self.web.cookie_name());
        match values.as_slice() {
            [] => Ok(None),
            [value] => Ok(Some(value.clone())),
            _ => Err(status(ApplicationError::Unauthenticated)),
        }
    }

    fn has_any_session_cookie(&self, metadata: &MetadataMap) -> bool {
        !cookie_values(metadata, SECURE_COOKIE).is_empty()
            || !cookie_values(metadata, DEVELOPMENT_COOKIE).is_empty()
    }

    fn client<T>(&self, request: &Request<T>) -> ClientInfo {
        let peer = request
            .remote_addr()
            .map(|address: SocketAddr| address.ip());
        let forwarded = request
            .metadata()
            .get_all("x-forwarded-for")
            .iter()
            .filter_map(|value| value.to_str().ok());
        let address = self.web.client_address(peer, forwarded);
        let user_agent = request
            .metadata()
            .get("user-agent")
            .and_then(|value| value.to_str().ok())
            .unwrap_or_default()
            .chars()
            .filter(|c| !c.is_control())
            .take(256)
            .collect();
        ClientInfo {
            user_agent,
            address,
        }
    }
}

fn transport<T>(request: &Request<T>) -> Transport {
    // Requests that bypassed the marker layer are treated as native.
    request
        .extensions()
        .get::<Transport>()
        .copied()
        .unwrap_or(Transport::Native)
}

fn bearer(metadata: &MetadataMap) -> Result<Option<String>, Status> {
    let mut values = metadata.get_all("authorization").iter();
    let Some(value) = values.next() else {
        return Ok(None);
    };
    if values.next().is_some() {
        return Err(status(ApplicationError::Unauthenticated));
    }
    value
        .to_str()
        .ok()
        .and_then(|value| value.strip_prefix("Bearer "))
        .map(|token| Some(token.trim().to_owned()))
        .ok_or_else(|| status(ApplicationError::Unauthenticated))
}

fn cookie_values(metadata: &MetadataMap, name: &str) -> Vec<String> {
    metadata
        .get_all("cookie")
        .iter()
        .filter_map(|value| value.to_str().ok())
        .flat_map(|header| header.split(';'))
        .filter_map(|pair| pair.trim().split_once('='))
        .filter(|(key, _)| *key == name)
        .map(|(_, value)| value.to_owned())
        .collect()
}

fn context(metadata: &MetadataMap, actor: Actor) -> ExecutionContext {
    let correlation = metadata
        .get("x-correlation-id")
        .and_then(|value| value.to_str().ok())
        .and_then(|value| Uuid::try_parse(value).ok())
        .and_then(|value| CorrelationId::try_from(value).ok())
        .unwrap_or_else(CorrelationId::generate);
    ExecutionContext::new(RequestId::generate(), correlation, None, actor)
}

/// Adds `Set-Cookie` and `Cache-Control: no-store` to a response.
pub(crate) fn set_cookie<T>(response: &mut tonic::Response<T>, cookie: &str) -> Result<(), Status> {
    let value: MetadataValue<_> = cookie
        .parse()
        .map_err(|_| status(ApplicationError::Internal))?;
    response.metadata_mut().insert("set-cookie", value);
    no_store(response);
    Ok(())
}

pub(crate) fn no_store<T>(response: &mut tonic::Response<T>) {
    response
        .metadata_mut()
        .insert("cache-control", MetadataValue::from_static("no-store"));
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Audit defect D4: only the configured proxy may name the client, and
    /// only the hop it appended last (after its own trusted hops) counts.
    #[test]
    fn forwarded_addresses_are_read_only_from_trusted_proxies() {
        let caddy: IpAddr = "172.31.250.10".parse().unwrap();
        let web = WebSecurity::new(
            vec!["https://demo.example.ts.net".into()],
            CookieMode::Secure,
            vec!["172.31.250.10/32".parse().unwrap()],
        )
        .unwrap();
        let ip = |value: &str| Some(value.parse::<IpAddr>().unwrap());
        let resolve = |peer: Option<IpAddr>, headers: &[&str]| {
            web.client_address(peer, headers.iter().copied())
        };

        // Through Caddy: the address Caddy determined.
        assert_eq!(
            resolve(Some(caddy), &["100.101.102.103"]),
            ip("100.101.102.103")
        );
        // A client-supplied prefix is ignored: the rightmost untrusted hop wins.
        assert_eq!(
            resolve(Some(caddy), &["203.0.113.9, 100.101.102.103"]),
            ip("100.101.102.103")
        );
        assert_eq!(
            resolve(Some(caddy), &["203.0.113.9", "100.101.102.103"]),
            ip("100.101.102.103")
        );
        // Trusted hops are skipped; a chain of only trusted hops is the peer.
        assert_eq!(
            resolve(Some(caddy), &["100.101.102.103, 172.31.250.10"]),
            ip("100.101.102.103")
        );
        assert_eq!(resolve(Some(caddy), &["172.31.250.10"]), Some(caddy));
        // No header, or a malformed last hop: the proxy itself.
        assert_eq!(resolve(Some(caddy), &[]), Some(caddy));
        assert_eq!(
            resolve(Some(caddy), &["203.0.113.9, not-an-ip"]),
            Some(caddy)
        );
        // Direct to the origin (any other peer): the header is ignored.
        let direct = ip("172.31.250.1");
        assert_eq!(resolve(direct, &["100.101.102.103"]), direct);
        assert_eq!(
            resolve(ip("127.0.0.1"), &["100.101.102.103"]),
            ip("127.0.0.1")
        );
        assert_eq!(resolve(None, &["100.101.102.103"]), None);
        // Without trusted proxies nothing is ever forwarded.
        let none = WebSecurity::new(
            vec!["https://demo.example.ts.net".into()],
            CookieMode::Secure,
            vec![],
        )
        .unwrap();
        assert_eq!(
            none.client_address(Some(caddy), ["100.101.102.103"].into_iter()),
            Some(caddy)
        );
    }

    #[test]
    fn origins_cookie_modes_and_cookie_attributes_are_strict() {
        let secure = WebSecurity::new(
            vec!["https://erp.example.vn".into()],
            CookieMode::Secure,
            vec![],
        )
        .unwrap();
        let token = SecretToken::generate();
        let cookie = secure.session_cookie(&token, Duration::from_secs(43_200));
        assert!(cookie.starts_with("__Host-vietstar_session="));
        for attribute in [
            "Path=/",
            "HttpOnly",
            "SameSite=Lax",
            "Secure",
            "Max-Age=43200",
        ] {
            assert!(cookie.contains(attribute), "{attribute}");
        }
        assert!(!cookie.contains("Domain"));
        assert!(secure.clear_cookie().contains("Max-Age=0"));
        for origin in [
            "*",
            "https://*.example.vn",
            "http://erp.example.vn",
            "https://erp.example.vn/",
        ] {
            assert!(
                WebSecurity::new(vec![origin.into()], CookieMode::Secure, vec![]).is_err(),
                "{origin}"
            );
        }
        assert!(WebSecurity::new(vec![], CookieMode::Secure, vec![]).is_err());
        assert!(
            WebSecurity::new(
                vec!["https://erp.example.vn".into()],
                CookieMode::InsecureLoopbackDevelopment,
                vec![]
            )
            .is_err()
        );
        let development = WebSecurity::new(
            vec![
                "http://localhost:5173".into(),
                "http://127.0.0.1:8080".into(),
            ],
            CookieMode::InsecureLoopbackDevelopment,
            vec![],
        )
        .unwrap();
        let cookie = development.session_cookie(&token, Duration::from_secs(60));
        assert!(cookie.starts_with("vietstar_session=") && !cookie.contains("Secure"));
    }

    #[test]
    fn cookies_and_bearer_tokens_parse_without_ambiguity() {
        let mut metadata = MetadataMap::new();
        metadata.insert(
            "cookie",
            "a=1; __Host-vietstar_session=abc; b=2".parse().unwrap(),
        );
        assert_eq!(
            cookie_values(&metadata, SECURE_COOKIE),
            vec!["abc".to_owned()]
        );
        metadata.append("cookie", "__Host-vietstar_session=def".parse().unwrap());
        assert_eq!(cookie_values(&metadata, SECURE_COOKIE).len(), 2);
        let mut metadata = MetadataMap::new();
        assert_eq!(bearer(&metadata).unwrap(), None);
        metadata.insert("authorization", "Bearer token".parse().unwrap());
        assert_eq!(bearer(&metadata).unwrap().as_deref(), Some("token"));
        metadata.insert("authorization", "Basic dXNlcg==".parse().unwrap());
        assert!(bearer(&metadata).is_err());
    }

    #[test]
    fn production_requires_secure_cookies_and_public_https_origins() {
        let web = |origins: &[&str], cookie| {
            WebSecurity::new(
                origins.iter().map(|o| (*o).to_owned()).collect(),
                cookie,
                vec![],
            )
            .unwrap()
        };
        let public = web(&["https://erp.example.vn"], CookieMode::Secure);
        assert!(public.require_production().is_ok());
        assert!(public.has_remote_origin());
        for origins in [
            &["http://localhost:5173"][..],
            &["https://localhost"],
            &["https://127.0.0.1:8443"],
            &["https://[::1]:8443"],
            &["https://erp.localhost"],
            &["https://erp.example.vn", "http://127.0.0.1:8080"],
        ] {
            assert!(
                web(origins, CookieMode::Secure)
                    .require_production()
                    .is_err(),
                "{origins:?}"
            );
        }
        let development = web(
            &["http://localhost:5173"],
            CookieMode::InsecureLoopbackDevelopment,
        );
        assert!(development.require_production().is_err());
        assert!(!development.has_remote_origin());
    }

    fn headers(pairs: &[(&'static str, &str)]) -> http::HeaderMap {
        let mut headers = http::HeaderMap::new();
        for (name, value) in pairs {
            headers.append(*name, value.parse().unwrap());
        }
        headers
    }

    #[test]
    fn only_grpc_content_types_reach_services_and_native_refuses_browser_headers() {
        for content_type in [
            "application/grpc-web",
            "application/grpc-web+proto",
            "application/grpc-web-text",
        ] {
            assert_eq!(
                classify(&headers(&[
                    ("content-type", content_type),
                    ("origin", "https://erp.example.vn"),
                    ("sec-fetch-site", "same-origin"),
                ])),
                Ok(Transport::Web),
                "{content_type}"
            );
        }
        for content_type in [
            "application/grpc",
            "application/grpc+proto",
            "application/grpc;charset=utf-8",
        ] {
            assert_eq!(
                classify(&headers(&[("content-type", content_type)])),
                Ok(Transport::Native),
                "{content_type}"
            );
        }
        assert_eq!(
            classify(&headers(&[
                ("content-type", "application/grpc"),
                ("sec-fetch-site", "none"),
            ])),
            Ok(Transport::Native),
            "a user-initiated fetch is not cross-context"
        );
        for content_type in [
            "",
            "text/plain",
            "application/json",
            "application/grpcx",
            "application/x-www-form-urlencoded",
            "multipart/form-data",
        ] {
            let pairs: &[(&'static str, &str)] = if content_type.is_empty() {
                &[]
            } else {
                &[("content-type", content_type)]
            };
            assert_eq!(
                classify(&headers(pairs)),
                Err(Refusal::NotGrpc),
                "{content_type}"
            );
        }
        for browser in [
            ("origin", "https://erp.example.vn"),
            ("origin", "null"),
            ("sec-fetch-site", "cross-site"),
            ("sec-fetch-site", "same-origin"),
        ] {
            assert_eq!(
                classify(&headers(&[("content-type", "application/grpc"), browser])),
                Err(Refusal::BrowserHeaders),
                "{browser:?}"
            );
        }
    }

    #[test]
    fn refusals_are_415_or_a_permission_denied_grpc_status() {
        let response: http::Response<String> = refusal(Refusal::NotGrpc);
        assert_eq!(response.status(), http::StatusCode::UNSUPPORTED_MEDIA_TYPE);
        let response: http::Response<String> = refusal(Refusal::BrowserHeaders);
        assert_eq!(response.status(), http::StatusCode::OK);
        assert_eq!(
            response.headers().get("grpc-status").unwrap(),
            &(tonic::Code::PermissionDenied as i32).to_string()
        );
    }
}
