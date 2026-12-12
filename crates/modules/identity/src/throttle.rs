//! Temporary, PostgreSQL-coordinated authentication throttling.
//!
//! Buckets are keyed by digests of the normalized identifier or the client
//! address, whether or not an account exists, so throttling reveals nothing
//! about account existence. Every attempt is reserved atomically *before* the
//! expensive or side-effecting work, so concurrent bursts cannot overrun a
//! limit. Blocks expire on their own; nothing here changes an account's
//! administrative status. A tight per-(account, source) bucket stops guessing
//! from one place, while the account-wide bucket only trips at a much higher
//! rate, so a distributed attacker cannot cheaply keep an employee locked out.
//! The user bucket joins the username and email of one account once it is
//! resolved, so alternating identifiers does not double the account limit.
//! Sources are IPv4 addresses or IPv6 /64 prefixes (see `auth::source_key`).

use crate::{policy::database, secret::throttle_key};
use sqlx::PgPool;
use std::time::Duration;
use vietstar_application::ApplicationError;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Bucket {
    LoginAccountSource,
    LoginAccount,
    /// Keyed by the resolved user ID, or by the identifier when no account
    /// matches, so it behaves the same whether or not the account exists.
    LoginUser,
    LoginSource,
    ResetAccountSource,
    ResetAccount,
    ResetSource,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Limit {
    /// Attempts allowed per window before blocking.
    pub attempts: i32,
    pub window: Duration,
    /// First block; doubles for each further attempt, up to `max_block`.
    pub base_block: Duration,
    pub max_block: Duration,
}

impl Bucket {
    const fn name(self) -> &'static str {
        match self {
            Self::LoginAccountSource => "login_account_source",
            Self::LoginAccount => "login_account",
            Self::LoginUser => "login_user",
            Self::LoginSource => "login_source",
            Self::ResetAccountSource => "reset_account_source",
            Self::ResetAccount => "reset_account",
            Self::ResetSource => "reset_source",
        }
    }

    pub const fn limit(self) -> Limit {
        const MINUTE: u64 = 60;
        match self {
            Self::LoginAccountSource => Limit {
                attempts: 5,
                window: Duration::from_secs(15 * MINUTE),
                base_block: Duration::from_secs(30),
                max_block: Duration::from_secs(15 * MINUTE),
            },
            Self::LoginAccount | Self::LoginUser => Limit {
                attempts: 20,
                window: Duration::from_secs(15 * MINUTE),
                base_block: Duration::from_secs(60),
                max_block: Duration::from_secs(15 * MINUTE),
            },
            Self::LoginSource => Limit {
                attempts: 50,
                window: Duration::from_secs(15 * MINUTE),
                base_block: Duration::from_secs(60),
                max_block: Duration::from_secs(30 * MINUTE),
            },
            Self::ResetAccountSource => Limit {
                attempts: 3,
                window: Duration::from_secs(60 * MINUTE),
                base_block: Duration::from_secs(15 * MINUTE),
                max_block: Duration::from_secs(60 * MINUTE),
            },
            // Several sources may legitimately ask for the same account's link;
            // the ceiling only bounds mail volume to one mailbox.
            Self::ResetAccount => Limit {
                attempts: 10,
                window: Duration::from_secs(60 * MINUTE),
                base_block: Duration::from_secs(15 * MINUTE),
                max_block: Duration::from_secs(60 * MINUTE),
            },
            Self::ResetSource => Limit {
                attempts: 20,
                window: Duration::from_secs(60 * MINUTE),
                base_block: Duration::from_secs(15 * MINUTE),
                max_block: Duration::from_secs(60 * MINUTE),
            },
        }
    }
}

/// Reserves one attempt, failing with `ResourceExhausted` while the key is
/// blocked or once this attempt exceeds the window's limit, which starts a
/// block that doubles with each further excess attempt. The increment and the
/// decision are one statement, so concurrent attempts each see their own count.
pub async fn reserve(pool: &PgPool, bucket: Bucket, value: &str) -> Result<(), ApplicationError> {
    let limit = bucket.limit();
    let key = throttle_key(bucket.name(), value);
    let (attempts, blocked): (i32, bool) = sqlx::query_as(
        "INSERT INTO identity_auth_throttle AS t
            (bucket, key_hash, window_started_at, attempts, blocked_until, updated_at)
         VALUES ($1, $2, clock_timestamp(), 1, NULL, clock_timestamp())
         ON CONFLICT (bucket, key_hash) DO UPDATE SET
            window_started_at = CASE
                WHEN t.blocked_until > clock_timestamp() THEN t.window_started_at
                WHEN t.window_started_at <= clock_timestamp() - $3 * INTERVAL '1 millisecond'
                THEN clock_timestamp() ELSE t.window_started_at END,
            attempts = CASE
                WHEN t.blocked_until > clock_timestamp() THEN t.attempts
                WHEN t.window_started_at <= clock_timestamp() - $3 * INTERVAL '1 millisecond'
                THEN 1 ELSE t.attempts + 1 END,
            updated_at = clock_timestamp()
         RETURNING attempts, COALESCE(blocked_until > clock_timestamp(), false)",
    )
    .bind(bucket.name())
    .bind(key.as_slice())
    .bind(millis(limit.window))
    .fetch_one(pool)
    .await
    .map_err(database)?;
    if blocked {
        return Err(ApplicationError::ResourceExhausted);
    }
    if attempts > limit.attempts {
        sqlx::query(
            "UPDATE identity_auth_throttle
             SET blocked_until = clock_timestamp() + LEAST(
                    $3::bigint, $4::bigint * power(2, LEAST($5 - 1, 20))::bigint
                 ) * INTERVAL '1 millisecond'
             WHERE bucket = $1 AND key_hash = $2",
        )
        .bind(bucket.name())
        .bind(key.as_slice())
        .bind(millis(limit.max_block))
        .bind(millis(limit.base_block))
        .bind(attempts - limit.attempts)
        .execute(pool)
        .await
        .map_err(database)?;
        return Err(ApplicationError::ResourceExhausted);
    }
    Ok(())
}

/// Returns one reserved attempt, for buckets that should count only failures.
pub async fn release(pool: &PgPool, bucket: Bucket, value: &str) -> Result<(), ApplicationError> {
    sqlx::query(
        "UPDATE identity_auth_throttle SET attempts = GREATEST(attempts - 1, 0)
         WHERE bucket = $1 AND key_hash = $2",
    )
    .bind(bucket.name())
    .bind(throttle_key(bucket.name(), value).as_slice())
    .execute(pool)
    .await
    .map_err(database)?;
    Ok(())
}

pub async fn clear(pool: &PgPool, bucket: Bucket, value: &str) -> Result<(), ApplicationError> {
    sqlx::query("DELETE FROM identity_auth_throttle WHERE bucket = $1 AND key_hash = $2")
        .bind(bucket.name())
        .bind(throttle_key(bucket.name(), value).as_slice())
        .execute(pool)
        .await
        .map_err(database)?;
    Ok(())
}

fn millis(duration: Duration) -> i64 {
    i64::try_from(duration.as_millis()).unwrap_or(i64::MAX)
}

/// Clears a bucket after an operation has already committed. A failure here
/// must not turn that committed success into an error, so it is logged; the
/// bucket's window then expires on its own.
pub async fn clear_after_commit(pool: &PgPool, bucket: Bucket, value: &str) {
    if let Err(error) = clear(pool, bucket, value).await {
        tracing::warn!(
            ?error,
            bucket = bucket.name(),
            "throttle bucket could not be cleared after a committed success"
        );
    }
}

/// Like `release`, after an operation has already committed; see `clear_after_commit`.
pub async fn release_after_commit(pool: &PgPool, bucket: Bucket, value: &str) {
    if let Err(error) = release(pool, bucket, value).await {
        tracing::warn!(
            ?error,
            bucket = bucket.name(),
            "throttle attempt could not be returned after a committed success"
        );
    }
}
