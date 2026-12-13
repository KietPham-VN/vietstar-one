//! Authenticates calls: session cookies over gRPC-Web, bearer tokens over
//! native gRPC, trusted origins and CSRF tokens.

use super::*;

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
    /// When the presented session ends regardless of activity.
    pub session_expires_at: DateTime<Utc>,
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
            session_expires_at: session.absolute_expires_at,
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

#[cfg(test)]
mod tests {
    use super::*;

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
