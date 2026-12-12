//! Identity configuration read from the environment at startup. Invalid
//! values stop the server rather than falling back to weaker settings.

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

/// Development origins used only when none are configured and the gRPC
/// listener is loopback: Vite directly and through the local Caddy proxy.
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

fn list(name: &str) -> Result<Vec<String>, ServerError> {
    Ok(variable(name)?
        .map(|value| {
            value
                .split(',')
                .map(str::trim)
                .filter(|item| !item.is_empty())
                .map(str::to_owned)
                .collect()
        })
        .unwrap_or_default())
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

    let mut origins = list("VIETSTAR_TRUSTED_ORIGINS")?;
    if origins.is_empty() {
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
    let cookie = match variable("VIETSTAR_INSECURE_DEV_COOKIES")?.as_deref() {
        None | Some("0") => CookieMode::Secure,
        Some("1") => {
            tracing::warn!("using non-Secure development session cookies on loopback");
            CookieMode::InsecureLoopbackDevelopment
        }
        Some(_) => return Err(invalid("VIETSTAR_INSECURE_DEV_COOKIES must be 0 or 1")),
    };
    let proxies = list("VIETSTAR_TRUSTED_PROXIES")?
        .iter()
        .map(|value| {
            value
                .parse::<IpNet>()
                .or_else(|_| value.parse::<std::net::IpAddr>().map(IpNet::from))
                .map_err(|_| invalid("VIETSTAR_TRUSTED_PROXIES must list IP addresses or CIDRs"))
        })
        .collect::<Result<Vec<_>, _>>()?;
    let web = WebSecurity::new(origins, cookie, proxies)?;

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

    let pool = PgPoolOptions::new()
        .max_connections(number("VIETSTAR_DATABASE_POOL_SIZE", 16u32)?)
        .acquire_timeout(Duration::from_secs(5))
        .connect(&database_url)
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
