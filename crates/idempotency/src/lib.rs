//! Successful command receipts in the command's PostgreSQL transaction.

use std::time::Duration;

use serde_json::Value;
use sha2::{Digest, Sha256};
use sqlx::{Postgres, Transaction, postgres::types::PgInterval, types::Json};
use uuid::Uuid;

pub const MAX_CLEANUP_BATCH: u32 = 1_000;

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Scope {
    caller_id: Uuid,
    command: String,
    key_hash: [u8; 32],
}

impl Scope {
    /// Use the server-authenticated caller and a stable command label. The
    /// original client key is hashed and never persisted.
    pub fn new(caller_id: Uuid, command: &str, key: &str) -> Result<Self, IdempotencyError> {
        let valid_command = (1..=128).contains(&command.len())
            && command
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || b"._:/-".contains(&byte));
        let valid_key = (1..=256).contains(&key.len()) && key.bytes().all(|b| b.is_ascii_graphic());
        if caller_id.is_nil() || !valid_command || !valid_key {
            return Err(IdempotencyError::InvalidScope);
        }
        Ok(Self {
            caller_id,
            command: command.to_owned(),
            key_hash: Sha256::digest(key.as_bytes()).into(),
        })
    }

    /// An advisory-lock collision can delay an unrelated command. Replay
    /// always compares the full persisted scope.
    fn lock_key(&self) -> i64 {
        let mut hash = Sha256::new();
        hash.update(b"vietstar-command-idempotency-v1\0");
        hash.update(self.caller_id.as_bytes());
        hash.update(self.command.as_bytes());
        hash.update([0]);
        hash.update(self.key_hash);
        let digest = hash.finalize();
        i64::from_be_bytes(
            digest[..8]
                .try_into()
                .expect("eight bytes in SHA-256 prefix"),
        )
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct Fingerprint([u8; 32]);

impl Fingerprint {
    /// Hash canonical bytes covering all inputs that affect the result,
    /// including any resource or tenant scope.
    pub fn sha256(canonical_request: &[u8]) -> Self {
        Self(Sha256::digest(canonical_request).into())
    }
}

#[derive(Debug, PartialEq)]
pub enum Acquisition {
    Acquired,
    Replay(Value),
}

#[derive(Debug, thiserror::Error)]
pub enum IdempotencyError {
    #[error("invalid idempotency scope")]
    InvalidScope,
    #[error("the idempotency key was already used for different request inputs")]
    Conflict,
    #[error("a live receipt already exists")]
    AlreadyCompleted,
    #[error("idempotency retention must fit a positive PostgreSQL interval")]
    InvalidRetention,
    #[error("cleanup batch must contain between one and 1000 receipts")]
    InvalidCleanupLimit,
    #[error("idempotency persistence failed")]
    Database(#[from] sqlx::Error),
}

impl From<IdempotencyError> for vietstar_application::ApplicationError {
    /// Clients learn only the public category. Misuse of this API by a module is internal.
    fn from(error: IdempotencyError) -> Self {
        match error {
            IdempotencyError::InvalidScope => Self::InvalidInput,
            IdempotencyError::Conflict => Self::Conflict,
            IdempotencyError::Database(_) => Self::Infrastructure,
            IdempotencyError::AlreadyCompleted
            | IdempotencyError::InvalidRetention
            | IdempotencyError::InvalidCleanupLimit => Self::Internal,
        }
    }
}

/// Serializes duplicate commands in a READ COMMITTED transaction. Authorize
/// before checking the receipt and keep this same transaction through the
/// business write and completion.
pub async fn acquire(
    tx: &mut Transaction<'_, Postgres>,
    scope: &Scope,
    fingerprint: &Fingerprint,
) -> Result<Acquisition, IdempotencyError> {
    lock(tx, scope).await?;
    let receipt: Option<(Vec<u8>, Json<Value>)> = sqlx::query_as(
        "SELECT fingerprint, response
         FROM command_idempotency
         WHERE caller_id = $1 AND command = $2 AND key_hash = $3
           AND expires_at > statement_timestamp()",
    )
    .bind(scope.caller_id)
    .bind(&scope.command)
    .bind(scope.key_hash.as_slice())
    .fetch_optional(tx.as_mut())
    .await?;

    match receipt {
        Some((stored, Json(response))) if stored == fingerprint.0 => {
            Ok(Acquisition::Replay(response))
        }
        Some(_) => Err(IdempotencyError::Conflict),
        None => Ok(Acquisition::Acquired),
    }
}

/// Persists an explicitly selected, non-sensitive successful response.
/// Call only after the same transaction acquired the scope.
pub async fn complete(
    tx: &mut Transaction<'_, Postgres>,
    scope: &Scope,
    fingerprint: &Fingerprint,
    response: &Value,
    retention: Duration,
) -> Result<(), IdempotencyError> {
    let microseconds = i64::try_from(retention.as_micros())
        .ok()
        .filter(|value| *value > 0)
        .ok_or(IdempotencyError::InvalidRetention)?;
    let retention = PgInterval {
        months: 0,
        days: 0,
        microseconds,
    };

    lock(tx, scope).await?;
    let result = sqlx::query(
        "INSERT INTO command_idempotency (
            caller_id, command, key_hash, fingerprint, response, completed_at, expires_at
         ) VALUES ($1, $2, $3, $4, $5, statement_timestamp(), statement_timestamp() + $6)
         ON CONFLICT (caller_id, command, key_hash) DO UPDATE
         SET fingerprint = EXCLUDED.fingerprint,
             response = EXCLUDED.response,
             completed_at = EXCLUDED.completed_at,
             expires_at = EXCLUDED.expires_at
         WHERE command_idempotency.expires_at <= EXCLUDED.completed_at",
    )
    .bind(scope.caller_id)
    .bind(&scope.command)
    .bind(scope.key_hash.as_slice())
    .bind(fingerprint.0.as_slice())
    .bind(Json(response))
    .bind(retention)
    .execute(tx.as_mut())
    .await?;

    if result.rows_affected() != 1 {
        return Err(IdempotencyError::AlreadyCompleted);
    }
    Ok(())
}

/// Deletes at most one bounded batch of expired receipts. Active deduplication
/// records remain intact and concurrent cleanup can skip locked rows.
pub async fn cleanup_expired(
    connection: &mut sqlx::PgConnection,
    limit: u32,
) -> Result<u64, IdempotencyError> {
    if !(1..=MAX_CLEANUP_BATCH).contains(&limit) {
        return Err(IdempotencyError::InvalidCleanupLimit);
    }
    let result = sqlx::query(
        "WITH expired AS (
            SELECT caller_id, command, key_hash
            FROM command_idempotency
            WHERE expires_at <= statement_timestamp()
            ORDER BY expires_at, caller_id, command, key_hash
            LIMIT $1
            FOR UPDATE SKIP LOCKED
         )
         DELETE FROM command_idempotency AS receipt USING expired
         WHERE (receipt.caller_id, receipt.command, receipt.key_hash)
             = (expired.caller_id, expired.command, expired.key_hash)",
    )
    .bind(i64::from(limit))
    .execute(connection)
    .await?;
    Ok(result.rows_affected())
}

async fn lock(tx: &mut Transaction<'_, Postgres>, scope: &Scope) -> Result<(), IdempotencyError> {
    sqlx::query("SELECT pg_advisory_xact_lock($1)")
        .bind(scope.lock_key())
        .execute(tx.as_mut())
        .await?;
    Ok(())
}
