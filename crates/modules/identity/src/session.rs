//! PostgreSQL-backed stateful sessions.

use crate::{domain::UserId, policy::database, secret::SecretToken};
use chrono::{DateTime, Utc};
use sqlx::{PgConnection, PgPool};
use std::time::Duration;
use uuid::Uuid;
use vietstar_application::ApplicationError;
use vietstar_shared_kernel::SessionId;

/// Idle expiry ends inactive sessions; absolute expiry bounds every session.
/// Activity extends the idle deadline at most once per `touch_interval`, so
/// concurrent requests do not all write the session row.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SessionConfig {
    pub idle_timeout: Duration,
    pub absolute_timeout: Duration,
    pub touch_interval: Duration,
}

impl Default for SessionConfig {
    fn default() -> Self {
        Self {
            idle_timeout: Duration::from_secs(30 * 60),
            absolute_timeout: Duration::from_secs(12 * 60 * 60),
            touch_interval: Duration::from_secs(60),
        }
    }
}

impl SessionConfig {
    pub fn validate(&self) -> Result<(), ApplicationError> {
        let minute = Duration::from_secs(60);
        let valid = self.idle_timeout >= minute
            && self.idle_timeout <= self.absolute_timeout
            && self.absolute_timeout <= Duration::from_secs(30 * 24 * 60 * 60)
            && self.touch_interval >= Duration::from_secs(1)
            && self.touch_interval < self.idle_timeout;
        valid.then_some(()).ok_or(ApplicationError::InvalidInput)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SessionKind {
    Browser,
    Native,
}

impl SessionKind {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Browser => "browser",
            Self::Native => "native",
        }
    }
}

impl sqlx::Type<sqlx::Postgres> for SessionKind {
    fn type_info() -> sqlx::postgres::PgTypeInfo {
        <&str as sqlx::Type<sqlx::Postgres>>::type_info()
    }

    fn compatible(ty: &sqlx::postgres::PgTypeInfo) -> bool {
        <&str as sqlx::Type<sqlx::Postgres>>::compatible(ty)
    }
}

/// Decoded at the row boundary; the database allows only these two kinds.
impl<'r> sqlx::Decode<'r, sqlx::Postgres> for SessionKind {
    fn decode(value: sqlx::postgres::PgValueRef<'r>) -> Result<Self, sqlx::error::BoxDynError> {
        match <&str as sqlx::Decode<sqlx::Postgres>>::decode(value)? {
            "browser" => Ok(Self::Browser),
            "native" => Ok(Self::Native),
            other => Err(format!("unknown session kind {other:?}").into()),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RevocationReason {
    Logout,
    LogoutAll,
    RevokedByUser,
    RevokedByAdmin,
    PasswordChanged,
    PasswordReset,
    AccountDisabled,
    SessionReplaced,
}

impl RevocationReason {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Logout => "logout",
            Self::LogoutAll => "logout_all",
            Self::RevokedByUser => "revoked_by_user",
            Self::RevokedByAdmin => "revoked_by_admin",
            Self::PasswordChanged => "password_changed",
            Self::PasswordReset => "password_reset",
            Self::AccountDisabled => "account_disabled",
            Self::SessionReplaced => "session_replaced",
        }
    }
}

/// The only place a raw session secret exists after login.
#[derive(Debug)]
pub struct NewSession {
    pub id: SessionId,
    pub token: SecretToken,
    pub absolute_expires_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct AuthenticatedSession {
    pub session_id: SessionId,
    pub user_id: UserId,
    /// When the session ends regardless of activity.
    pub absolute_expires_at: DateTime<Utc>,
}

/// Client details stored for the user's session list. Bounded and optional.
#[derive(Debug, Clone, Default)]
pub struct ClientInfo {
    pub user_agent: String,
    pub address: Option<std::net::IpAddr>,
}

pub(crate) async fn create(
    connection: &mut PgConnection,
    config: &SessionConfig,
    user_id: UserId,
    kind: SessionKind,
    client: &ClientInfo,
) -> Result<NewSession, ApplicationError> {
    let id = SessionId::generate();
    let token = SecretToken::generate();
    let user_agent: String = client.user_agent.chars().take(256).collect();
    let absolute_expires_at: DateTime<Utc> = sqlx::query_scalar(
        "INSERT INTO identity_sessions (
            id, user_id, token_hash, kind, created_at, last_seen_at, idle_expires_at,
            absolute_expires_at, user_agent, client_ip
         ) VALUES (
            $1, $2, $3, $4, clock_timestamp(), clock_timestamp(),
            clock_timestamp() + $5 * INTERVAL '1 millisecond',
            clock_timestamp() + $6 * INTERVAL '1 millisecond', $7, $8::inet
         ) RETURNING absolute_expires_at",
    )
    .bind(id.as_uuid())
    .bind(user_id.as_uuid())
    .bind(token.digest().as_slice())
    .bind(kind.as_str())
    .bind(millis(config.idle_timeout))
    .bind(millis(config.absolute_timeout))
    .bind(user_agent)
    .bind(client.address.map(|address| address.to_string()))
    .fetch_one(connection)
    .await
    .map_err(database)?;
    Ok(NewSession {
        id,
        token,
        absolute_expires_at,
    })
}

/// Validates a presented token for a transport kind and records activity at
/// most once per touch interval. Disabled users' sessions never validate.
pub async fn authenticate(
    pool: &PgPool,
    config: &SessionConfig,
    token: &SecretToken,
    kind: SessionKind,
) -> Result<Option<AuthenticatedSession>, ApplicationError> {
    let row: Option<(Uuid, Uuid, DateTime<Utc>)> = sqlx::query_as(
        "WITH live AS (
            SELECT s.id, s.user_id, s.last_seen_at, s.absolute_expires_at
            FROM identity_sessions s
            JOIN identity_users u ON u.id = s.user_id AND u.status = 'active'
            WHERE s.token_hash = $1 AND s.kind = $2 AND s.revoked_at IS NULL
              AND s.idle_expires_at > clock_timestamp()
              AND s.absolute_expires_at > clock_timestamp()
         ), touched AS (
            UPDATE identity_sessions s
            SET last_seen_at = clock_timestamp(),
                idle_expires_at = LEAST(
                    clock_timestamp() + $3 * INTERVAL '1 millisecond', s.absolute_expires_at
                )
            FROM live
            WHERE s.id = live.id
              AND live.last_seen_at < clock_timestamp() - $4 * INTERVAL '1 millisecond'
            RETURNING s.id
         )
         SELECT id, user_id, absolute_expires_at FROM live",
    )
    .bind(token.digest().as_slice())
    .bind(kind.as_str())
    .bind(millis(config.idle_timeout))
    .bind(millis(config.touch_interval))
    .fetch_optional(pool)
    .await
    .map_err(database)?;
    row.map(|(session, user, absolute_expires_at)| {
        Ok(AuthenticatedSession {
            session_id: SessionId::try_from(session).map_err(|_| ApplicationError::Internal)?,
            user_id: UserId::try_from(user).map_err(|_| ApplicationError::Internal)?,
            absolute_expires_at,
        })
    })
    .transpose()
}

pub(crate) async fn revoke_one(
    connection: &mut PgConnection,
    session_id: SessionId,
    user_id: UserId,
    reason: RevocationReason,
) -> Result<bool, ApplicationError> {
    let result = sqlx::query(
        "UPDATE identity_sessions SET revoked_at = clock_timestamp(), revoked_reason = $3
         WHERE id = $1 AND user_id = $2 AND revoked_at IS NULL",
    )
    .bind(session_id.as_uuid())
    .bind(user_id.as_uuid())
    .bind(reason.as_str())
    .execute(connection)
    .await
    .map_err(database)?;
    Ok(result.rows_affected() == 1)
}

/// Revokes every live session of the user, optionally keeping one.
pub(crate) async fn revoke_all(
    connection: &mut PgConnection,
    user_id: UserId,
    except: Option<SessionId>,
    reason: RevocationReason,
) -> Result<u64, ApplicationError> {
    let result = sqlx::query(
        "UPDATE identity_sessions SET revoked_at = clock_timestamp(), revoked_reason = $3
         WHERE user_id = $1 AND revoked_at IS NULL AND ($2::uuid IS NULL OR id <> $2)",
    )
    .bind(user_id.as_uuid())
    .bind(except.map(|id| id.as_uuid()))
    .bind(reason.as_str())
    .execute(connection)
    .await
    .map_err(database)?;
    Ok(result.rows_affected())
}

#[derive(Debug, Clone, PartialEq, Eq, sqlx::FromRow)]
pub struct SessionView {
    pub id: Uuid,
    pub kind: SessionKind,
    pub created_at: DateTime<Utc>,
    pub last_seen_at: DateTime<Utc>,
    pub idle_expires_at: DateTime<Utc>,
    pub absolute_expires_at: DateTime<Utc>,
    pub user_agent: String,
}

pub(crate) async fn list_live(
    connection: &mut PgConnection,
    user_id: UserId,
) -> Result<Vec<SessionView>, ApplicationError> {
    sqlx::query_as(
        "SELECT id, kind, created_at, last_seen_at, idle_expires_at, absolute_expires_at, user_agent
         FROM identity_sessions
         WHERE user_id = $1 AND revoked_at IS NULL
           AND idle_expires_at > clock_timestamp() AND absolute_expires_at > clock_timestamp()
         ORDER BY created_at DESC, id DESC
         LIMIT 100",
    )
    .bind(user_id.as_uuid())
    .fetch_all(connection)
    .await
    .map_err(database)
}

fn millis(duration: Duration) -> i64 {
    i64::try_from(duration.as_millis()).unwrap_or(i64::MAX)
}
