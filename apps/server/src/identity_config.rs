//! Identity configuration read from the environment at startup. Invalid
//! values stop the server rather than falling back to weaker settings.
//!
//! `VIETSTAR_ENVIRONMENT` decides whether development conveniences may apply.
//! It defaults to `development`; a loopback listener is never taken as a sign
//! of development, since a production host often listens on loopback behind
//! a local reverse proxy. In `production` the server refuses to start unless:
//! - `VIETSTAR_TRUSTED_ORIGINS` lists only https origins on non-loopback hosts;
//! - `VIETSTAR_TRUSTED_PROXIES` is set, to CIDRs or to `none` when clients
//!   connect directly, so throttles never silently treat a proxy as the client;
//! - session cookies are Secure (`VIETSTAR_INSECURE_DEV_COOKIES=1` is refused).

use ipnet::IpNet;
use sqlx::postgres::PgPoolOptions;
use std::{io, net::SocketAddr, sync::Arc, time::Duration};
use vietstar_identity::{
    GlobalScopeOnly, Identity, IdentityConfig,
    mail::{DisabledMail, MailSink, SmtpMailer},
    maintenance,
    password::{HashingConfig, PasswordHasher},
    session::SessionConfig,
};
use vietstar_shared_kernel::{Actor, CorrelationId, ExecutionContext, RequestId};
use vietstar_transport_grpc::{Authenticator, CookieMode, WebSecurity};

type ServerError = Box<dyn std::error::Error + Send + Sync>;

/// Development origins used only in development, when none are configured and
/// the gRPC listener is loopback: Vite directly and through the local Caddy proxy.
const LOOPBACK_DEVELOPMENT_ORIGINS: [&str; 4] = [
    "http://localhost:5173",
    "http://127.0.0.1:5173",
    "http://localhost:8080",
    "http://127.0.0.1:8080",
];

pub(crate) fn invalid(message: impl Into<String>) -> ServerError {
    io::Error::new(io::ErrorKind::InvalidInput, message.into()).into()
}

pub(crate) fn variable(name: &str) -> Result<Option<String>, ServerError> {
    match std::env::var(name) {
        Ok(value) if value.trim().is_empty() => Ok(None),
        Ok(value) => Ok(Some(value.trim().to_owned())),
        Err(std::env::VarError::NotPresent) => Ok(None),
        Err(_) => Err(invalid(format!("{name} must be valid Unicode"))),
    }
}

fn number<T: std::str::FromStr>(name: &str, default: T) -> Result<T, ServerError> {
    variable(name)?.map_or(Ok(default), |value| {
        value
            .parse()
            .map_err(|_| invalid(format!("{name} must be a number")))
    })
}

fn split_list(value: &str) -> Vec<String> {
    value
        .split(',')
        .map(str::trim)
        .filter(|item| !item.is_empty())
        .map(str::to_owned)
        .collect()
}

/// The deployment environment, from `VIETSTAR_ENVIRONMENT`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Environment {
    /// The default. Allows loopback development origins and cookies.
    Development,
    /// Refuses every development-only setting; see the module documentation.
    Production,
}

impl Environment {
    fn parse(value: Option<&str>) -> Result<Self, ServerError> {
        match value {
            None | Some("development") => Ok(Self::Development),
            Some("production") => Ok(Self::Production),
            Some(_) => Err(invalid(
                "VIETSTAR_ENVIRONMENT must be development or production",
            )),
        }
    }

    pub fn is_production(self) -> bool {
        self == Self::Production
    }
}

/// Reads `VIETSTAR_ENVIRONMENT`. Callers gating other development-only
/// switches, such as gRPC reflection, use this same value.
pub fn environment() -> Result<Environment, ServerError> {
    Environment::parse(variable("VIETSTAR_ENVIRONMENT")?.as_deref())
}

/// Browser-facing settings as read from the environment, before validation.
#[derive(Debug, Default)]
struct WebSettings {
    /// `VIETSTAR_TRUSTED_ORIGINS`, comma-separated.
    origins: Option<String>,
    /// `VIETSTAR_INSECURE_DEV_COOKIES`.
    insecure_cookies: Option<String>,
    /// `VIETSTAR_TRUSTED_PROXIES`: comma-separated CIDRs or addresses, or `none`.
    proxies: Option<String>,
}

impl WebSettings {
    fn from_env() -> Result<Self, ServerError> {
        Ok(Self {
            origins: variable("VIETSTAR_TRUSTED_ORIGINS")?,
            insecure_cookies: variable("VIETSTAR_INSECURE_DEV_COOKIES")?,
            proxies: variable("VIETSTAR_TRUSTED_PROXIES")?,
        })
    }
}

fn web_security(
    environment: Environment,
    grpc: SocketAddr,
    settings: &WebSettings,
) -> Result<WebSecurity, ServerError> {
    let production = environment.is_production();
    let mut origins = settings
        .origins
        .as_deref()
        .map(split_list)
        .unwrap_or_default();
    if origins.is_empty() {
        if production {
            return Err(invalid(
                "VIETSTAR_TRUSTED_ORIGINS is required when VIETSTAR_ENVIRONMENT=production",
            ));
        }
        if !grpc.ip().is_loopback() {
            return Err(invalid(
                "VIETSTAR_TRUSTED_ORIGINS is required when gRPC listens beyond loopback",
            ));
        }
        tracing::warn!(
            "VIETSTAR_TRUSTED_ORIGINS is not set; trusting loopback development origins"
        );
        origins = LOOPBACK_DEVELOPMENT_ORIGINS.map(str::to_owned).to_vec();
    }
    let cookie = match settings.insecure_cookies.as_deref() {
        None | Some("0") => CookieMode::Secure,
        Some("1") if production => {
            return Err(invalid(
                "VIETSTAR_INSECURE_DEV_COOKIES=1 is refused when VIETSTAR_ENVIRONMENT=production",
            ));
        }
        Some("1") => {
            tracing::warn!("using non-Secure development session cookies on loopback");
            CookieMode::InsecureLoopbackDevelopment
        }
        Some(_) => return Err(invalid("VIETSTAR_INSECURE_DEV_COOKIES must be 0 or 1")),
    };
    let proxies = match settings.proxies.as_deref() {
        None if production => {
            return Err(invalid(
                "VIETSTAR_TRUSTED_PROXIES is required when VIETSTAR_ENVIRONMENT=production; \
                 list the reverse proxy CIDRs, or `none` when clients connect directly",
            ));
        }
        None => None,
        Some("none") => Some(Vec::new()),
        Some(value) => Some(
            split_list(value)
                .iter()
                .map(|value| {
                    value
                        .parse::<IpNet>()
                        .or_else(|_| value.parse::<std::net::IpAddr>().map(IpNet::from))
                        .map_err(|_| {
                            invalid(
                                "VIETSTAR_TRUSTED_PROXIES must list IP addresses or CIDRs, or be `none`",
                            )
                        })
                })
                .collect::<Result<Vec<_>, _>>()?,
        ),
    };
    let declared = proxies.is_some();
    let web = WebSecurity::new(origins, cookie, proxies.unwrap_or_default())?;
    if production {
        web.require_production()
            .map_err(|error| invalid(format!("VIETSTAR_ENVIRONMENT=production: {error}")))?;
    } else if web.has_remote_origin() && !declared {
        tracing::warn!(
            "trusted origins are not loopback but VIETSTAR_TRUSTED_PROXIES is not set; \
             behind a reverse proxy every client shares one throttle source. \
             Set it to the proxy CIDRs, or to `none` when clients connect directly"
        );
    }
    Ok(web)
}

/// Builds the identity module when `DATABASE_URL` is set. The permission
/// catalog is synchronized on startup; migrations must already be applied.
pub async fn identity(
    grpc: SocketAddr,
) -> Result<Option<(Authenticator, sqlx::PgPool)>, ServerError> {
    let Some(database_url) = variable("DATABASE_URL")? else {
        tracing::warn!("DATABASE_URL is not set; identity services are disabled");
        return Ok(None);
    };
    let sessions = SessionConfig {
        idle_timeout: Duration::from_secs(number("VIETSTAR_SESSION_IDLE_MINUTES", 30u64)? * 60),
        absolute_timeout: Duration::from_secs(
            number("VIETSTAR_SESSION_ABSOLUTE_HOURS", 12u64)? * 3600,
        ),
        ..SessionConfig::default()
    };
    sessions.validate().map_err(|_| {
        invalid("session timeouts must satisfy 1 min <= idle <= absolute <= 30 days")
    })?;
    let defaults = HashingConfig::default();
    let hashing = HashingConfig {
        memory_kib: number("VIETSTAR_ARGON2_MEMORY_KIB", defaults.memory_kib)?,
        iterations: number("VIETSTAR_ARGON2_ITERATIONS", defaults.iterations)?,
        parallelism: number("VIETSTAR_ARGON2_PARALLELISM", defaults.parallelism)?,
        max_concurrent: number(
            "VIETSTAR_PASSWORD_HASH_CONCURRENCY",
            defaults.max_concurrent,
        )?,
        ..defaults
    };
    let hasher = Arc::new(PasswordHasher::new(hashing)?);

    let web = web_security(environment()?, grpc, &WebSettings::from_env()?)?;

    let mail: Arc<dyn MailSink> = match variable("VIETSTAR_SMTP_URL")? {
        Some(smtp) => {
            let base_url = variable("VIETSTAR_APP_BASE_URL")?.ok_or_else(|| {
                invalid("VIETSTAR_APP_BASE_URL is required with VIETSTAR_SMTP_URL")
            })?;
            let from = variable("VIETSTAR_MAIL_FROM")?
                .ok_or_else(|| invalid("VIETSTAR_MAIL_FROM is required with VIETSTAR_SMTP_URL"))?;
            SmtpMailer::new(&smtp, &from, &base_url)?
        }
        None => {
            tracing::warn!("VIETSTAR_SMTP_URL is not set; activation and reset email is disabled");
            Arc::new(DisabledMail)
        }
    };

    // Requests end after 30 s (the gRPC and HTTP deadlines), but a dropped
    // request does not stop a statement already running in PostgreSQL. These
    // bound the database work itself; no request path legitimately runs longer.
    let connect = database_url
        .parse::<sqlx::postgres::PgConnectOptions>()?
        .options([
            ("statement_timeout", "30s"),
            ("lock_timeout", "10s"),
            ("idle_in_transaction_session_timeout", "60s"),
        ]);
    let pool = PgPoolOptions::new()
        .max_connections(number("VIETSTAR_DATABASE_POOL_SIZE", 16u32)?)
        .acquire_timeout(Duration::from_secs(5))
        .connect_with(connect)
        .await?;
    let context = ExecutionContext::new(
        RequestId::generate(),
        CorrelationId::generate(),
        None,
        Actor::Anonymous,
    );
    let report = maintenance::sync_permissions(&pool, &context)
        .await
        .map_err(|error| {
            invalid(format!(
                "permission catalog sync failed ({error}); are migrations applied?"
            ))
        })?;
    tracing::info!(
        upserted = report.upserted,
        deprecated = report.deprecated,
        revived = report.revived,
        "permission catalog synchronized"
    );
    if maintenance::active_administrators(&pool).await? == 0 {
        tracing::warn!("no active administrator exists; run `task iam:bootstrap-admin`");
    }
    let identity = Identity::new(
        pool.clone(),
        hasher,
        IdentityConfig {
            sessions,
            ..IdentityConfig::default()
        },
        mail,
        Arc::new(GlobalScopeOnly),
    )?;
    Ok(Some((Authenticator::new(Arc::new(identity), web), pool)))
}

#[cfg(test)]
mod tests {
    use super::*;

    const LOOPBACK: &str = "127.0.0.1:50051";
    const PUBLIC: &str = "0.0.0.0:50051";

    fn settings(
        origins: Option<&str>,
        cookies: Option<&str>,
        proxies: Option<&str>,
    ) -> WebSettings {
        WebSettings {
            origins: origins.map(str::to_owned),
            insecure_cookies: cookies.map(str::to_owned),
            proxies: proxies.map(str::to_owned),
        }
    }

    fn check(
        environment: Environment,
        listener: &str,
        settings: &WebSettings,
    ) -> Result<WebSecurity, String> {
        web_security(environment, listener.parse().unwrap(), settings)
            .map_err(|error| error.to_string())
    }

    #[test]
    fn the_environment_defaults_to_development_and_rejects_unknown_values() {
        assert_eq!(Environment::parse(None).unwrap(), Environment::Development);
        assert_eq!(
            Environment::parse(Some("development")).unwrap(),
            Environment::Development
        );
        assert!(
            Environment::parse(Some("production"))
                .unwrap()
                .is_production()
        );
        for value in ["prod", "Production", "staging", "1"] {
            assert!(Environment::parse(Some(value)).is_err(), "{value}");
        }
    }

    #[test]
    fn production_requires_explicit_public_https_origins_proxies_and_secure_cookies() {
        let production = Environment::Production;
        let origin = Some("https://erp.example.vn");
        for proxies in ["none", "10.0.0.0/8", "10.0.0.5, 192.168.1.0/24"] {
            let web = check(production, LOOPBACK, &settings(origin, None, Some(proxies)))
                .unwrap_or_else(|error| panic!("{proxies}: {error}"));
            assert_eq!(web.cookie_mode(), CookieMode::Secure);
        }
        assert!(
            check(
                production,
                LOOPBACK,
                &settings(origin, Some("0"), Some("none"))
            )
            .is_ok()
        );
        // A loopback listener does not make the defaults acceptable.
        let refused = [
            settings(None, None, Some("none")),
            settings(origin, None, None),
            settings(origin, Some("1"), Some("none")),
            settings(Some("http://localhost:5173"), None, Some("none")),
            settings(Some("https://localhost:8443"), None, Some("none")),
            settings(
                Some("https://erp.example.vn,http://127.0.0.1:8080"),
                None,
                Some("none"),
            ),
            settings(origin, None, Some("everyone")),
        ];
        for settings in &refused {
            for listener in [LOOPBACK, PUBLIC] {
                assert!(
                    check(production, listener, settings).is_err(),
                    "{settings:?} on {listener}"
                );
            }
        }
        let error = check(production, LOOPBACK, &settings(origin, None, None)).unwrap_err();
        assert!(error.contains("VIETSTAR_TRUSTED_PROXIES"), "{error}");
    }

    #[test]
    fn development_keeps_loopback_conveniences() {
        let development = Environment::Development;
        // Default origins on a loopback listener only.
        assert!(check(development, LOOPBACK, &settings(None, None, None)).is_ok());
        assert!(check(development, PUBLIC, &settings(None, None, None)).is_err());
        let insecure = check(
            development,
            LOOPBACK,
            &settings(Some("http://localhost:5173"), Some("1"), None),
        )
        .unwrap();
        assert_eq!(
            insecure.cookie_mode(),
            CookieMode::InsecureLoopbackDevelopment
        );
        assert!(
            check(
                development,
                LOOPBACK,
                &settings(Some("https://erp.example.vn"), Some("1"), None)
            )
            .is_err()
        );
        // Public origins without declared proxies still start, with a warning.
        assert!(
            check(
                development,
                LOOPBACK,
                &settings(Some("https://erp.example.vn"), None, None)
            )
            .is_ok()
        );
        assert!(check(development, LOOPBACK, &settings(None, Some("yes"), None)).is_err());
        assert!(
            check(
                development,
                LOOPBACK,
                &settings(None, None, Some("not-an-ip"))
            )
            .is_err()
        );
    }
}
