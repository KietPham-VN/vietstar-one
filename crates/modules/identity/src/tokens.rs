//! One-time links for password reset and account activation. Only the
//! digest of a token is stored.

use crate::{policy::database, secret::SecretToken};
use sqlx::PgConnection;
use std::time::Duration;
use uuid::Uuid;
use vietstar_application::ApplicationError;

/// Issues a new token. Earlier unexpired tokens stay valid: issuing is
/// reachable anonymously (`request_password_reset`), so it must not let anyone
/// invalidate a link its owner already holds. Redeeming any token consumes all
/// of the user's others (`consume_tokens`), and commands that must retire old
/// links, such as an email change, call `consume_tokens` first.
pub(crate) async fn issue_token(
    connection: &mut PgConnection,
    user: Uuid,
    purpose: &str,
    lifetime: Duration,
) -> Result<SecretToken, ApplicationError> {
    let token = SecretToken::generate();
    sqlx::query(
        "INSERT INTO identity_password_tokens (id, user_id, purpose, token_hash, created_at, expires_at)
         VALUES ($1, $2, $3, $4, clock_timestamp(), clock_timestamp() + $5 * INTERVAL '1 millisecond')",
    )
    .bind(Uuid::now_v7())
    .bind(user)
    .bind(purpose)
    .bind(token.digest().as_slice())
    .bind(i64::try_from(lifetime.as_millis()).unwrap_or(i64::MAX))
    .execute(connection)
    .await
    .map_err(database)?;
    Ok(token)
}

/// Invalidates every outstanding reset and activation token of the user.
pub(crate) async fn consume_tokens(
    connection: &mut PgConnection,
    user: Uuid,
) -> Result<(), ApplicationError> {
    sqlx::query(
        "UPDATE identity_password_tokens SET consumed_at = clock_timestamp()
         WHERE user_id = $1 AND consumed_at IS NULL",
    )
    .bind(user)
    .execute(connection)
    .await
    .map_err(database)?;
    Ok(())
}
