//! Operator procedures run from the `vietstar-admin` CLI or at startup. None
//! of them is reachable over the network.

use crate::{
    audit,
    domain::{DisplayName, EmailAddress, Permission, UserId, Username},
    password::{Password, PasswordHasher, PasswordRejection},
    policy::database,
    session::{self, RevocationReason},
    tokens::consume_tokens,
};
use sqlx::{PgConnection, PgPool};
use uuid::Uuid;
use vietstar_application::ApplicationError;
use vietstar_shared_kernel::ExecutionContext;

const ADMINISTRATOR_ROLE_NAME: &str = "Administrator";
const ADMINISTRATOR_ROLE_DESCRIPTION: &str =
    "System role holding every identity permission. Assignments are global and never expire.";

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct SyncReport {
    pub upserted: u64,
    pub deprecated: u64,
    /// Deprecated codes the source catalog defines again. Each returns with no
    /// holders: its old direct grants were revoked and it was removed from
    /// custom roles. The Administrator role holds it again.
    pub revived: u64,
}

/// Makes the database catalog match the source catalog and keeps the system
/// administrator role holding every catalog permission. Idempotent and safe
/// to run concurrently. Codes removed from the source are marked deprecated,
/// never deleted, and stop authorizing immediately.
///
/// A deprecated code that the source defines again never silently restores
/// the access it gave before: a returning code may not mean what it meant,
/// and its old grants were made by people who could no longer review them.
/// Keeping it deprecated would instead leave a catalog permission that no one,
/// administrators included, could ever hold. So it is revived empty: in the
/// same transaction its live direct grants are revoked (kept for history) and
/// it is removed from every custom role, whose version is bumped. Anyone who
/// needs it must be granted it again, through the normal delegation rules.
pub async fn sync_permissions(
    pool: &PgPool,
    context: &ExecutionContext,
) -> Result<SyncReport, ApplicationError> {
    {
        let mut db_tx = crate::begin(pool).await?;
        let result: Result<_, ApplicationError> = async {
            let tx = &mut db_tx;
            sqlx::query(
                "SELECT pg_advisory_xact_lock(hashtextextended('vietstar.identity.catalog', 0))",
            )
            .execute(tx.as_mut())
            .await
            .map_err(database)?;
            let codes: Vec<&str> = Permission::ALL.iter().map(|p| p.code()).collect();
            let descriptions: Vec<&str> = Permission::ALL.iter().map(|p| p.description()).collect();
            let revived: Vec<String> = sqlx::query_scalar(
                "SELECT code FROM identity_permissions
             WHERE deprecated_at IS NOT NULL AND code = ANY($1::text[])
             ORDER BY code FOR UPDATE",
            )
            .bind(&codes)
            .fetch_all(tx.as_mut())
            .await
            .map_err(database)?;
            if !revived.is_empty() {
                sqlx::query(
                    "UPDATE identity_permission_grants
                 SET revoked_at = GREATEST(clock_timestamp(), granted_at)
                 WHERE permission_code = ANY($1::text[]) AND revoked_at IS NULL",
                )
                .bind(&revived)
                .execute(tx.as_mut())
                .await
                .map_err(database)?;
                sqlx::query(
                    "WITH removed AS (
                    DELETE FROM identity_role_permissions
                    WHERE permission_code = ANY($1::text[])
                    RETURNING role_id
                 )
                 UPDATE identity_roles
                 SET version = version + 1, updated_at = clock_timestamp()
                 WHERE system_key IS NULL AND id IN (SELECT role_id FROM removed)",
                )
                .bind(&revived)
                .execute(tx.as_mut())
                .await
                .map_err(database)?;
                tracing::warn!(
                    codes = ?revived,
                    "deprecated permissions returned to the catalog without their old grants"
                );
            }
            let upserted = sqlx::query(
                "INSERT INTO identity_permissions (code, description, created_at)
             SELECT code, description, clock_timestamp()
             FROM unnest($1::text[], $2::text[]) AS catalog(code, description)
             ON CONFLICT (code) DO UPDATE
             SET description = EXCLUDED.description, deprecated_at = NULL
             WHERE identity_permissions.description IS DISTINCT FROM EXCLUDED.description
                OR identity_permissions.deprecated_at IS NOT NULL",
            )
            .bind(&codes)
            .bind(&descriptions)
            .execute(tx.as_mut())
            .await
            .map_err(database)?
            .rows_affected();
            let deprecated = sqlx::query(
                "UPDATE identity_permissions SET deprecated_at = clock_timestamp()
             WHERE deprecated_at IS NULL AND NOT (code = ANY($1::text[]))",
            )
            .bind(&codes)
            .execute(tx.as_mut())
            .await
            .map_err(database)?
            .rows_affected();
            let role = ensure_administrator_role(tx.as_mut()).await?;
            sqlx::query(
                "DELETE FROM identity_role_permissions
             WHERE role_id = $1 AND NOT (permission_code = ANY($2::text[]))",
            )
            .bind(role)
            .bind(&codes)
            .execute(tx.as_mut())
            .await
            .map_err(database)?;
            sqlx::query(
                "INSERT INTO identity_role_permissions (role_id, permission_code)
             SELECT $1, code FROM unnest($2::text[]) AS code ON CONFLICT DO NOTHING",
            )
            .bind(role)
            .bind(&codes)
            .execute(tx.as_mut())
            .await
            .map_err(database)?;
            if upserted > 0 || deprecated > 0 || !revived.is_empty() {
                audit(
                    tx,
                    context,
                    None,
                    "identity.catalog.synchronized",
                    "identity.role",
                    role,
                )
                .await?;
            }
            Ok(SyncReport {
                upserted,
                deprecated,
                revived: u64::try_from(revived.len()).unwrap_or(u64::MAX),
            })
        }
        .await;
        crate::settle(db_tx, result).await
    }
}

async fn ensure_administrator_role(
    connection: &mut PgConnection,
) -> Result<Uuid, ApplicationError> {
    sqlx::query(
        "INSERT INTO identity_roles (id, name, description, system_key, version, created_at, updated_at)
         VALUES ($1, $2, $3, 'administrator', 1, clock_timestamp(), clock_timestamp())
         ON CONFLICT (system_key) DO NOTHING",
    )
    .bind(Uuid::now_v7())
    .bind(ADMINISTRATOR_ROLE_NAME)
    .bind(ADMINISTRATOR_ROLE_DESCRIPTION)
    .execute(&mut *connection)
    .await
    .map_err(|error| {
        if vietstar_database::is_unique_violation(&error) {
            // A custom role already uses the name; rename it, then retry.
            ApplicationError::Conflict
        } else {
            database(error)
        }
    })?;
    sqlx::query_scalar("SELECT id FROM identity_roles WHERE system_key = 'administrator'")
        .fetch_one(connection)
        .await
        .map_err(database)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BootstrapOutcome {
    Created(Uuid),
    /// An active global administrator already exists; nothing was changed.
    AlreadyBootstrapped,
}

#[derive(Debug, thiserror::Error)]
pub enum BootstrapError {
    #[error("the password does not meet the policy: {}", .0.code())]
    Password(PasswordRejection),
    #[error("invalid username, email or display name")]
    InvalidAccount,
    #[error("the username or email is already used by another account; use recover-admin for it")]
    AccountExists,
    #[error("identity operation failed: {0}")]
    Application(#[from] ApplicationError),
}

pub struct AdminAccount<'a> {
    pub username: &'a str,
    pub email: &'a str,
    pub display_name: &'a str,
}

/// Creates the first administrator. Does nothing when an active global
/// administrator exists, so it is safe to repeat, and an advisory lock makes
/// concurrent runs create at most one account.
pub async fn bootstrap_admin(
    pool: &PgPool,
    hasher: &PasswordHasher,
    context: &ExecutionContext,
    account: AdminAccount<'_>,
    password: &str,
) -> Result<BootstrapOutcome, BootstrapError> {
    let username = Username::parse(account.username).map_err(|_| BootstrapError::InvalidAccount)?;
    let email = EmailAddress::parse(account.email).map_err(|_| BootstrapError::InvalidAccount)?;
    let display_name =
        DisplayName::parse(account.display_name).map_err(|_| BootstrapError::InvalidAccount)?;
    let password = Password::new_secret(
        password,
        &[username.as_str(), email.as_str(), display_name.as_str()],
    )
    .map_err(BootstrapError::Password)?;
    sync_permissions(pool, context).await?;
    if active_administrators(pool).await? > 0 {
        return Ok(BootstrapOutcome::AlreadyBootstrapped);
    }
    let hash = hasher.hash(password).await?;
    let outcome = {
        let mut db_tx = crate::begin(pool).await?;
        let result: Result<_, ApplicationError> = async {
            let tx = &mut db_tx;
            sqlx::query(
                "SELECT pg_advisory_xact_lock(hashtextextended('vietstar.identity.bootstrap', 0))",
            )
            .execute(tx.as_mut())
            .await
            .map_err(database)?;
            let role = crate::policy::lock_administrator_role(tx.as_mut()).await?;
            if count_administrators(tx.as_mut(), role).await? > 0 {
                return Ok(BootstrapOutcome::AlreadyBootstrapped);
            }
            let id = Uuid::now_v7();
            sqlx::query(
                "INSERT INTO identity_users (
                id, username, email, display_name, status, password_hash, password_changed_at,
                version, created_at, updated_at
             ) VALUES ($1, $2, $3, $4, 'active', $5, clock_timestamp(), 1, clock_timestamp(),
                       clock_timestamp())",
            )
            .bind(id)
            .bind(username.as_str())
            .bind(email.as_str())
            .bind(display_name.as_str())
            .bind(&hash)
            .execute(tx.as_mut())
            .await
            .map_err(|error| {
                if vietstar_database::is_unique_violation(&error) {
                    ApplicationError::Conflict
                } else {
                    database(error)
                }
            })?;
            assign_administrator(tx.as_mut(), id, role).await?;
            audit(
                tx,
                context,
                None,
                "identity.admin.bootstrapped",
                "identity.user",
                id,
            )
            .await?;
            Ok(BootstrapOutcome::Created(id))
        }
        .await;
        crate::settle(db_tx, result).await
    }
    .map_err(|error| match error {
        ApplicationError::Conflict => BootstrapError::AccountExists,
        other => BootstrapError::Application(other),
    })?;
    Ok(outcome)
}

/// Break-glass recovery for an existing account, for operators with database
/// credentials: sets a new password, reactivates the account, revokes its
/// sessions and outstanding links, and ensures a global administrator
/// assignment. Audited.
pub async fn recover_admin(
    pool: &PgPool,
    hasher: &PasswordHasher,
    context: &ExecutionContext,
    username: &str,
    password: &str,
) -> Result<Uuid, BootstrapError> {
    let username = Username::parse(username).map_err(|_| BootstrapError::InvalidAccount)?;
    sync_permissions(pool, context).await?;
    let account: Option<(Uuid, String, String)> =
        sqlx::query_as("SELECT id, email, display_name FROM identity_users WHERE username = $1")
            .bind(username.as_str())
            .fetch_optional(pool)
            .await
            .map_err(database)?;
    let (id, email, display_name) = account.ok_or(BootstrapError::InvalidAccount)?;
    let password = Password::new_secret(password, &[username.as_str(), &email, &display_name])
        .map_err(BootstrapError::Password)?;
    let hash = hasher.hash(password).await?;
    let user = UserId::try_from(id).map_err(|_| BootstrapError::InvalidAccount)?;
    {
        let mut db_tx = crate::begin(pool).await?;
        let result: Result<_, ApplicationError> = async {
            let tx = &mut db_tx;
            let role = crate::policy::lock_administrator_role(tx.as_mut()).await?;
            sqlx::query(
                "UPDATE identity_users
             SET status = 'active', password_hash = $2, password_changed_at = clock_timestamp(),
                 version = version + 1, updated_at = clock_timestamp()
             WHERE id = $1",
            )
            .bind(id)
            .bind(&hash)
            .execute(tx.as_mut())
            .await
            .map_err(database)?;
            session::revoke_all(tx.as_mut(), user, None, RevocationReason::PasswordReset).await?;
            consume_tokens(tx.as_mut(), id).await?;
            assign_administrator(tx.as_mut(), id, role).await?;
            audit(
                tx,
                context,
                None,
                "identity.admin.recovered",
                "identity.user",
                id,
            )
            .await
        }
        .await;
        crate::settle(db_tx, result).await
    }?;
    Ok(id)
}

async fn assign_administrator(
    connection: &mut PgConnection,
    user: Uuid,
    role: Uuid,
) -> Result<(), ApplicationError> {
    sqlx::query(
        "INSERT INTO identity_role_assignments (id, user_id, role_id, scope_kind, granted_at)
         VALUES ($1, $2, $3, 'global', clock_timestamp())
         ON CONFLICT DO NOTHING",
    )
    .bind(Uuid::now_v7())
    .bind(user)
    .bind(role)
    .execute(connection)
    .await
    .map_err(database)?;
    Ok(())
}

async fn count_administrators(
    connection: &mut PgConnection,
    role: Uuid,
) -> Result<i64, ApplicationError> {
    sqlx::query_scalar(
        "SELECT count(DISTINCT u.id) FROM identity_users u
         JOIN identity_role_assignments a ON a.user_id = u.id
         WHERE a.role_id = $1 AND a.revoked_at IS NULL AND a.expires_at IS NULL
           AND a.scope_kind = 'global' AND u.status = 'active'",
    )
    .bind(role)
    .fetch_one(connection)
    .await
    .map_err(database)
}

/// Active global administrators; zero when the system role does not exist yet.
pub async fn active_administrators(pool: &PgPool) -> Result<i64, ApplicationError> {
    sqlx::query_scalar(
        "SELECT count(DISTINCT u.id) FROM identity_users u
         JOIN identity_role_assignments a ON a.user_id = u.id
         JOIN identity_roles r ON r.id = a.role_id AND r.system_key = 'administrator'
         WHERE a.revoked_at IS NULL AND a.expires_at IS NULL
           AND a.scope_kind = 'global' AND u.status = 'active'",
    )
    .fetch_one(pool)
    .await
    .map_err(database)
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct CleanupReport {
    pub sessions: u64,
    pub tokens: u64,
    pub throttles: u64,
}

/// Deletes sessions and links that ended more than a week ago and idle
/// throttling rows, at most `batch` rows of each kind per call.
pub async fn cleanup(pool: &PgPool, batch: i64) -> Result<CleanupReport, ApplicationError> {
    let batch = batch.clamp(1, 10_000);
    let sessions = sqlx::query(
        "DELETE FROM identity_sessions WHERE id IN (
            SELECT id FROM identity_sessions
            WHERE COALESCE(revoked_at, LEAST(idle_expires_at, absolute_expires_at))
                  < clock_timestamp() - INTERVAL '7 days'
            LIMIT $1)",
    )
    .bind(batch)
    .execute(pool)
    .await
    .map_err(database)?
    .rows_affected();
    let tokens = sqlx::query(
        "DELETE FROM identity_password_tokens WHERE id IN (
            SELECT id FROM identity_password_tokens
            WHERE COALESCE(consumed_at, expires_at) < clock_timestamp() - INTERVAL '7 days'
            LIMIT $1)",
    )
    .bind(batch)
    .execute(pool)
    .await
    .map_err(database)?
    .rows_affected();
    let throttles = sqlx::query(
        "DELETE FROM identity_auth_throttle WHERE (bucket, key_hash) IN (
            SELECT bucket, key_hash FROM identity_auth_throttle
            WHERE updated_at < clock_timestamp() - INTERVAL '1 day'
              AND (blocked_until IS NULL OR blocked_until < clock_timestamp())
            LIMIT $1)",
    )
    .bind(batch)
    .execute(pool)
    .await
    .map_err(database)?
    .rows_affected();
    Ok(CleanupReport {
        sessions,
        tokens,
        throttles,
    })
}
