//! Authentication of gRPC and gRPC-Web requests.
//!
//! Browsers authenticate with an HttpOnly session cookie over gRPC-Web only.
//! Native clients authenticate with a bearer token over native gRPC only. A
//! request carrying both kinds of credential, or the wrong kind for its
//! transport, is rejected. Cookie-authenticated requests must come from a
//! trusted Origin and, except for reading the current user, carry the CSRF
//! token bound to the session.

use crate::convert::status;
use chrono::{DateTime, Utc};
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
mod authenticator;
mod marker;

pub use authenticator::Authenticator;
pub(crate) use authenticator::Csrf;
pub(crate) use marker::TransportMarkerLayer;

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
}
