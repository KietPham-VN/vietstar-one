//! The PostgreSQL pool every module shares.

use crate::config::{ServerError, number, variable};
use sqlx::postgres::{PgConnectOptions, PgPoolOptions};
use std::time::Duration;

/// `DATABASE_URL`; without it the server runs only the system services.
pub fn url() -> Result<Option<String>, ServerError> {
    let url = variable("DATABASE_URL")?;
    if url.is_none() {
        tracing::warn!("DATABASE_URL is not set; identity and catalog services are disabled");
    }
    Ok(url)
}

pub async fn connect(url: &str) -> Result<sqlx::PgPool, ServerError> {
    // Requests end after 30 s (the gRPC and HTTP deadlines), but a dropped
    // request does not stop a statement already running in PostgreSQL. These
    // bound the database work itself; no request path legitimately runs longer.
    let connect = url.parse::<PgConnectOptions>()?.options([
        ("statement_timeout", "30s"),
        ("lock_timeout", "10s"),
        ("idle_in_transaction_session_timeout", "60s"),
    ]);
    Ok(PgPoolOptions::new()
        .max_connections(number("VIETSTAR_DATABASE_POOL_SIZE", 16u32)?)
        .acquire_timeout(Duration::from_secs(5))
        .connect_with(connect)
        .await?)
}
