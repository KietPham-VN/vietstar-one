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
    net::{IpAddr, SocketAddr},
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

impl<S, B> tower::Service<http::Request<B>> for TransportMarker<S>
where
    S: tower::Service<http::Request<B>>,
{
    type Response = S::Response;
    type Error = S::Error;
    type Future = S::Future;

    fn poll_ready(&mut self, cx: &mut Context<'_>) -> Poll<Result<(), Self::Error>> {
        self.0.poll_ready(cx)
    }

    fn call(&mut self, mut request: http::Request<B>) -> Self::Future {
        let web = request
            .headers()
            .get(http::header::CONTENT_TYPE)
            .and_then(|value| value.to_str().ok())
            .is_some_and(|value| value.starts_with("application/grpc-web"));
        request.extensions_mut().insert(if web {
            Transport::Web
        } else {
            Transport::Native
        });
        self.0.call(request)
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

    pub fn cookie_mode(&self) -> CookieMode {
        self.cookie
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

fn is_loopback_authority(authority: &str) -> bool {
    let host = if let Some(bracketed) = authority.strip_prefix('[') {
        bracketed.split(']').next().unwrap_or_default()
    } else {
        authority.split(':').next().unwrap_or_default()
    };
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

    /// The peer address, or the client named by a trusted reverse proxy.
    /// X-Forwarded-For is read only when the direct peer is a configured proxy,
    /// taking the rightmost address that is not itself a trusted proxy.
    fn client<T>(&self, request: &Request<T>) -> ClientInfo {
        let peer = request
            .remote_addr()
            .map(|address: SocketAddr| address.ip());
        let trusted = |ip: &IpAddr| self.web.trusted_proxies.iter().any(|net| net.contains(ip));
        let address = match peer {
            Some(ip) if trusted(&ip) => request
                .metadata()
                .get_all("x-forwarded-for")
                .iter()
                .filter_map(|value| value.to_str().ok())
                .flat_map(|value| value.split(','))
                .filter_map(|part| part.trim().parse::<IpAddr>().ok())
                .rev()
                .find(|ip| !trusted(ip))
                .or(Some(ip)),
            other => other,
        };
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
}
