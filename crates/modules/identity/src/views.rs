//! Read models returned by identity commands and queries. They never contain
//! password hashes, token digests or other secrets.

use crate::{domain::Scope, policy::database};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use sqlx::PgConnection;
use uuid::Uuid;
use vietstar_application::ApplicationError;

/// An account's lifecycle state. Decoded at the row boundary and serialized
/// as the same snake_case text the database stores, as receipts always were.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum UserStatus {
    PendingActivation,
    Active,
    Disabled,
}

impl UserStatus {
    pub const fn code(self) -> &'static str {
        match self {
            Self::PendingActivation => "pending_activation",
            Self::Active => "active",
            Self::Disabled => "disabled",
        }
    }

    pub fn parse(code: &str) -> Option<Self> {
        match code {
            "pending_activation" => Some(Self::PendingActivation),
            "active" => Some(Self::Active),
            "disabled" => Some(Self::Disabled),
            _ => None,
        }
    }
}

impl sqlx::Type<sqlx::Postgres> for UserStatus {
    fn type_info() -> sqlx::postgres::PgTypeInfo {
        <&str as sqlx::Type<sqlx::Postgres>>::type_info()
    }

    fn compatible(ty: &sqlx::postgres::PgTypeInfo) -> bool {
        <&str as sqlx::Type<sqlx::Postgres>>::compatible(ty)
    }
}

impl<'r> sqlx::Decode<'r, sqlx::Postgres> for UserStatus {
    fn decode(value: sqlx::postgres::PgValueRef<'r>) -> Result<Self, sqlx::error::BoxDynError> {
        let code = <&str as sqlx::Decode<sqlx::Postgres>>::decode(value)?;
        Self::parse(code).ok_or_else(|| format!("unknown user status {code:?}").into())
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, sqlx::FromRow)]
pub struct UserView {
    pub id: Uuid,
    pub username: String,
    pub email: String,
    pub display_name: String,
    pub status: UserStatus,
    pub version: i64,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

macro_rules! user_columns {
    () => {
        "id, username, email, display_name, status, version, created_at, updated_at"
    };
}

pub(crate) const USER_COLUMNS: &str = user_columns!();

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, sqlx::FromRow)]
pub struct RoleView {
    pub id: Uuid,
    pub name: String,
    pub description: String,
    pub system: bool,
    pub version: i64,
    pub permission_codes: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AssignmentView {
    pub id: Uuid,
    pub user_id: Uuid,
    pub role_id: Uuid,
    pub role_name: String,
    pub scope: Scope,
    pub granted_at: DateTime<Utc>,
    pub expires_at: Option<DateTime<Utc>>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct GrantView {
    pub id: Uuid,
    pub user_id: Uuid,
    pub code: String,
    pub scope: Scope,
    pub granted_at: DateTime<Utc>,
    pub expires_at: Option<DateTime<Utc>>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, sqlx::FromRow)]
pub struct AuditView {
    pub id: Uuid,
    pub action: String,
    pub resource_type: String,
    pub resource_id: Uuid,
    pub actor_id: Option<Uuid>,
    pub request_id: Uuid,
    pub correlation_id: Uuid,
    pub occurred_at: DateTime<Utc>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PageOf<T> {
    pub items: Vec<T>,
    pub next_page_token: Option<String>,
}

pub(crate) async fn load_user(
    connection: &mut PgConnection,
    id: Uuid,
) -> Result<Option<UserView>, ApplicationError> {
    sqlx::query_as(concat!(
        "SELECT ",
        user_columns!(),
        " FROM identity_users WHERE id = $1"
    ))
    .bind(id)
    .fetch_optional(connection)
    .await
    .map_err(database)
}

macro_rules! role_select {
    () => {
        "SELECT r.id, r.name, r.description, r.system_key IS NOT NULL AS system,
        r.version,
        COALESCE(
            array_agg(rp.permission_code ORDER BY rp.permission_code)
                FILTER (WHERE rp.permission_code IS NOT NULL),
            '{}'
        ) AS permission_codes
     FROM identity_roles r
     LEFT JOIN identity_role_permissions rp ON rp.role_id = r.id
     WHERE r.deleted_at IS NULL"
    };
}

pub(crate) async fn load_role(
    connection: &mut PgConnection,
    id: Uuid,
) -> Result<Option<RoleView>, ApplicationError> {
    sqlx::query_as(concat!(role_select!(), " AND r.id = $1 GROUP BY r.id"))
        .bind(id)
        .fetch_optional(connection)
        .await
        .map_err(database)
}

pub(crate) async fn list_roles(
    connection: &mut PgConnection,
) -> Result<Vec<RoleView>, ApplicationError> {
    sqlx::query_as(concat!(
        role_select!(),
        " GROUP BY r.id ORDER BY r.system_key IS NULL, lower(r.name), r.id LIMIT 500"
    ))
    .fetch_all(connection)
    .await
    .map_err(database)
}

type AssignmentRow = (
    Uuid,
    Uuid,
    Uuid,
    String,
    String,
    Option<String>,
    Option<Uuid>,
    DateTime<Utc>,
    Option<DateTime<Utc>>,
);

macro_rules! assignment_select {
    () => {
        "SELECT a.id, a.user_id, a.role_id, r.name, a.scope_kind,
        a.scope_type, a.scope_id, a.granted_at, a.expires_at
     FROM identity_role_assignments a
     JOIN identity_roles r ON r.id = a.role_id
     WHERE a.revoked_at IS NULL"
    };
}

fn assignment(row: AssignmentRow) -> Result<AssignmentView, ApplicationError> {
    let (id, user_id, role_id, role_name, kind, kind_type, scope_id, granted_at, expires_at) = row;
    Ok(AssignmentView {
        id,
        user_id,
        role_id,
        role_name,
        scope: Scope::from_db(&kind, kind_type, scope_id).ok_or(ApplicationError::Internal)?,
        granted_at,
        expires_at,
    })
}

pub(crate) async fn load_assignment(
    connection: &mut PgConnection,
    id: Uuid,
) -> Result<Option<AssignmentView>, ApplicationError> {
    sqlx::query_as::<_, AssignmentRow>(concat!(assignment_select!(), " AND a.id = $1"))
        .bind(id)
        .fetch_optional(connection)
        .await
        .map_err(database)?
        .map(assignment)
        .transpose()
}

/// Live assignments, including expired ones so administrators can see and remove them.
pub(crate) async fn list_assignments(
    connection: &mut PgConnection,
    user_id: Uuid,
) -> Result<Vec<AssignmentView>, ApplicationError> {
    sqlx::query_as::<_, AssignmentRow>(concat!(
        assignment_select!(),
        " AND a.user_id = $1 ORDER BY a.granted_at, a.id LIMIT 500"
    ))
    .bind(user_id)
    .fetch_all(connection)
    .await
    .map_err(database)?
    .into_iter()
    .map(assignment)
    .collect()
}

type GrantRow = (
    Uuid,
    Uuid,
    String,
    String,
    Option<String>,
    Option<Uuid>,
    DateTime<Utc>,
    Option<DateTime<Utc>>,
);

macro_rules! grant_select {
    () => {
        "SELECT id, user_id, permission_code, scope_kind, scope_type, scope_id,
        granted_at, expires_at
     FROM identity_permission_grants
     WHERE revoked_at IS NULL"
    };
}

fn grant(row: GrantRow) -> Result<GrantView, ApplicationError> {
    let (id, user_id, code, kind, kind_type, scope_id, granted_at, expires_at) = row;
    Ok(GrantView {
        id,
        user_id,
        code,
        scope: Scope::from_db(&kind, kind_type, scope_id).ok_or(ApplicationError::Internal)?,
        granted_at,
        expires_at,
    })
}

pub(crate) async fn load_grant(
    connection: &mut PgConnection,
    id: Uuid,
) -> Result<Option<GrantView>, ApplicationError> {
    sqlx::query_as::<_, GrantRow>(concat!(grant_select!(), " AND id = $1"))
        .bind(id)
        .fetch_optional(connection)
        .await
        .map_err(database)?
        .map(grant)
        .transpose()
}

pub(crate) async fn list_grants(
    connection: &mut PgConnection,
    user_id: Uuid,
) -> Result<Vec<GrantView>, ApplicationError> {
    sqlx::query_as::<_, GrantRow>(concat!(
        grant_select!(),
        " AND user_id = $1 ORDER BY permission_code, granted_at, id LIMIT 500"
    ))
    .bind(user_id)
    .fetch_all(connection)
    .await
    .map_err(database)?
    .into_iter()
    .map(grant)
    .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::Value;

    /// Receipts of `create_user` and `create_role` as stored before views
    /// carried typed enums. Receipts live for 24 hours, so a replay after
    /// an upgrade must decode what the previous release stored.
    const RECORDED_USER: &str = r#"{
        "id": "0193b6a0-0000-7000-8000-000000000010",
        "username": "henry.ly",
        "email": "henry.ly@example.vn",
        "display_name": "Henry",
        "status": "pending_activation",
        "version": 1,
        "created_at": "2026-12-12T08:30:00Z",
        "updated_at": "2026-12-12T08:30:00Z"
    }"#;
    const RECORDED_ROLE: &str = r#"{
        "id": "0193b6a0-0000-7000-8000-000000000011",
        "name": "Creators",
        "description": "",
        "system": false,
        "version": 1,
        "permission_codes": ["identity.users.create", "identity.users.read"]
    }"#;

    #[test]
    fn receipts_recorded_by_earlier_releases_still_decode() {
        let user: Value = serde_json::from_str(RECORDED_USER).unwrap();
        let decoded: UserView = serde_json::from_value(user.clone()).unwrap();
        assert_eq!(serde_json::to_value(&decoded).unwrap(), user);
        assert_eq!(decoded.status, UserStatus::PendingActivation);
        for status in [
            UserStatus::PendingActivation,
            UserStatus::Active,
            UserStatus::Disabled,
        ] {
            assert_eq!(serde_json::to_value(status).unwrap(), status.code());
            assert_eq!(UserStatus::parse(status.code()), Some(status));
        }
        let mut altered = user.clone();
        altered["status"] = Value::from("unheard_of");
        assert!(serde_json::from_value::<UserView>(altered).is_err());
        let role: Value = serde_json::from_str(RECORDED_ROLE).unwrap();
        let decoded: RoleView = serde_json::from_value(role.clone()).unwrap();
        assert_eq!(serde_json::to_value(&decoded).unwrap(), role);
    }
}
