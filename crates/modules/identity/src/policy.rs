//! Central, default-deny policy evaluation.
//!
//! A request is authorized only when its principal is a live session of an
//! active user and at least one live grant of the required permission has a
//! scope covering the resource. Each grant's scope stays attached to that grant;
//! permissions and scopes from different grants are never combined.

use crate::domain::{AllowedScopes, Permission, ResourceScopes, Scope, UserId};
use chrono::{DateTime, Utc};
use sqlx::PgConnection;
use uuid::Uuid;
use vietstar_application::ApplicationError;
use vietstar_shared_kernel::{Actor, ExecutionContext, SessionId};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Principal {
    pub user_id: UserId,
    pub session_id: SessionId,
}

impl Principal {
    pub fn from_context(context: &ExecutionContext) -> Result<Self, ApplicationError> {
        match (context.actor, context.session_id) {
            (Actor::Principal(user_id), Some(session_id)) => Ok(Self {
                user_id,
                session_id,
            }),
            (Actor::Service(_), _) => Err(ApplicationError::PermissionDenied),
            _ => Err(ApplicationError::Unauthenticated),
        }
    }
}

/// Commands lock the session, user and grant rows they relied on (`FOR SHARE`)
/// until commit. A concurrent disable, revocation or grant removal therefore
/// waits, and once it commits no command authorized by the old state can commit.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Lock {
    Shared,
    None,
}

pub async fn require(
    connection: &mut PgConnection,
    context: &ExecutionContext,
    permission: Permission,
    resource: &ResourceScopes,
    lock: Lock,
) -> Result<Principal, ApplicationError> {
    require_all(connection, context, &[permission], resource, lock).await
}

/// `require` for several permissions on one resource: verifies the principal
/// once, then checks the permissions in order, locking each one's grants as
/// it goes, and stops at the first that does not cover the resource. The
/// rows locked are the same, in the same order, as consecutive `require`
/// calls would lock.
pub async fn require_all(
    connection: &mut PgConnection,
    context: &ExecutionContext,
    permissions: &[Permission],
    resource: &ResourceScopes,
    lock: Lock,
) -> Result<Principal, ApplicationError> {
    let principal = Principal::from_context(context)?;
    verify_principal(connection, principal, lock).await?;
    for &permission in permissions {
        let scopes = grant_scopes(connection, principal.user_id, permission, lock).await?;
        if !scopes.iter().any(|scope| resource.is_covered_by(scope)) {
            return Err(ApplicationError::PermissionDenied);
        }
    }
    Ok(principal)
}

/// For list, search, count and detail queries over scoped resources. An empty
/// result denies; callers must filter rows to exactly these scopes in SQL.
pub async fn allowed_scopes(
    connection: &mut PgConnection,
    context: &ExecutionContext,
    permission: Permission,
) -> Result<(Principal, AllowedScopes), ApplicationError> {
    let principal = Principal::from_context(context)?;
    verify_principal(connection, principal, Lock::None).await?;
    let scopes = grant_scopes(connection, principal.user_id, permission, Lock::None).await?;
    let allowed = AllowedScopes::from_scopes(&scopes);
    if allowed.is_empty() {
        return Err(ApplicationError::PermissionDenied);
    }
    Ok((principal, allowed))
}

pub(crate) async fn verify_principal(
    connection: &mut PgConnection,
    principal: Principal,
    lock: Lock,
) -> Result<(), ApplicationError> {
    macro_rules! principal {
        () => {
            "SELECT u.id FROM identity_users u
         JOIN identity_sessions s ON s.user_id = u.id
         WHERE u.id = $1 AND s.id = $2 AND u.status = 'active' AND s.revoked_at IS NULL
           AND s.idle_expires_at > statement_timestamp()
           AND s.absolute_expires_at > statement_timestamp()"
        };
    }
    let sql = match lock {
        Lock::Shared => concat!(principal!(), " FOR SHARE OF u, s"),
        Lock::None => principal!(),
    };
    let found: Option<Uuid> = sqlx::query_scalar(sql)
        .bind(principal.user_id.as_uuid())
        .bind(principal.session_id.as_uuid())
        .fetch_optional(&mut *connection)
        .await
        .map_err(database)?;
    found.map(|_| ()).ok_or(ApplicationError::Unauthenticated)
}

type ScopeRow = (String, Option<String>, Option<Uuid>);

async fn grant_scopes(
    connection: &mut PgConnection,
    user_id: UserId,
    permission: Permission,
    lock: Lock,
) -> Result<Vec<Scope>, ApplicationError> {
    macro_rules! role {
        () => {
            "SELECT a.scope_kind, a.scope_type, a.scope_id
         FROM identity_role_assignments a
         JOIN identity_role_permissions rp ON rp.role_id = a.role_id
         JOIN identity_roles r ON r.id = a.role_id
         JOIN identity_permissions p ON p.code = rp.permission_code
         WHERE a.user_id = $1 AND rp.permission_code = $2 AND a.revoked_at IS NULL
           AND (a.expires_at IS NULL OR a.expires_at > statement_timestamp())
           AND r.deleted_at IS NULL AND p.deprecated_at IS NULL"
        };
    }
    macro_rules! direct {
        () => {
            "SELECT g.scope_kind, g.scope_type, g.scope_id
         FROM identity_permission_grants g
         JOIN identity_permissions p ON p.code = g.permission_code
         WHERE g.user_id = $1 AND g.permission_code = $2 AND g.revoked_at IS NULL
           AND (g.expires_at IS NULL OR g.expires_at > statement_timestamp())
           AND p.deprecated_at IS NULL"
        };
    }
    let (role, direct) = match lock {
        Lock::Shared => (
            concat!(role!(), " FOR SHARE OF a, rp"),
            concat!(direct!(), " FOR SHARE OF g"),
        ),
        Lock::None => (role!(), direct!()),
    };
    let mut rows: Vec<ScopeRow> = sqlx::query_as(role)
        .bind(user_id.as_uuid())
        .bind(permission.code())
        .fetch_all(&mut *connection)
        .await
        .map_err(database)?;
    rows.extend(
        sqlx::query_as::<_, ScopeRow>(direct)
            .bind(user_id.as_uuid())
            .bind(permission.code())
            .fetch_all(&mut *connection)
            .await
            .map_err(database)?,
    );
    Ok(rows
        .into_iter()
        .filter_map(|(kind, kind_type, id)| Scope::from_db(&kind, kind_type, id))
        .collect())
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum GrantSource {
    Role { id: Uuid, name: String },
    Direct { id: Uuid },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EffectiveGrant {
    pub permission: Permission,
    pub scope: Scope,
    pub source: GrantSource,
    pub expires_at: Option<DateTime<Utc>>,
}

/// Live grants of known, non-deprecated permissions. Unknown codes are dropped.
/// With `Lock::Shared`, the user's assignments, their roles' permission rows and
/// direct grants are locked until commit, so delegation decisions based on them
/// cannot be invalidated by a concurrent revocation.
pub(crate) async fn effective_grants(
    connection: &mut PgConnection,
    user_id: UserId,
    lock: Lock,
) -> Result<Vec<EffectiveGrant>, ApplicationError> {
    if lock == Lock::Shared {
        for statement in [
            "SELECT 1 FROM identity_role_assignments
             WHERE user_id = $1 AND revoked_at IS NULL FOR SHARE",
            "SELECT 1 FROM identity_role_permissions
             WHERE role_id IN (
                SELECT role_id FROM identity_role_assignments
                WHERE user_id = $1 AND revoked_at IS NULL
             ) FOR SHARE",
            "SELECT 1 FROM identity_permission_grants
             WHERE user_id = $1 AND revoked_at IS NULL FOR SHARE",
        ] {
            sqlx::query(statement)
                .bind(user_id.as_uuid())
                .execute(&mut *connection)
                .await
                .map_err(database)?;
        }
    }
    type Row = (
        String,
        String,
        Option<String>,
        Option<Uuid>,
        bool,
        Uuid,
        Option<String>,
        Option<DateTime<Utc>>,
    );
    let rows: Vec<Row> = sqlx::query_as(
        "SELECT rp.permission_code, a.scope_kind, a.scope_type, a.scope_id, true, r.id, r.name, a.expires_at
         FROM identity_role_assignments a
         JOIN identity_roles r ON r.id = a.role_id AND r.deleted_at IS NULL
         JOIN identity_role_permissions rp ON rp.role_id = a.role_id
         JOIN identity_permissions p ON p.code = rp.permission_code AND p.deprecated_at IS NULL
         WHERE a.user_id = $1 AND a.revoked_at IS NULL
           AND (a.expires_at IS NULL OR a.expires_at > statement_timestamp())
         UNION ALL
         SELECT g.permission_code, g.scope_kind, g.scope_type, g.scope_id, false, g.id, NULL, g.expires_at
         FROM identity_permission_grants g
         JOIN identity_permissions p ON p.code = g.permission_code AND p.deprecated_at IS NULL
         WHERE g.user_id = $1 AND g.revoked_at IS NULL
           AND (g.expires_at IS NULL OR g.expires_at > statement_timestamp())
         ORDER BY 1, 2, 6",
    )
    .bind(user_id.as_uuid())
    .fetch_all(connection)
    .await
    .map_err(database)?;
    Ok(rows
        .into_iter()
        .filter_map(
            |(code, kind, kind_type, scope_id, role, source_id, name, expires_at)| {
                Some(EffectiveGrant {
                    permission: Permission::parse(&code)?,
                    scope: Scope::from_db(&kind, kind_type, scope_id)?,
                    source: if role {
                        GrantSource::Role {
                            id: source_id,
                            name: name.unwrap_or_default(),
                        }
                    } else {
                        GrantSource::Direct { id: source_id }
                    },
                    expires_at,
                })
            },
        )
        .collect())
}

/// Adds `AND (<scope predicate>)` restricting rows to the allowed scopes. Rows
/// outside every allowed scope are never returned or counted; an empty
/// allowance matches nothing. Columns are trusted SQL identifiers.
pub fn push_scope_filter(
    builder: &mut sqlx::QueryBuilder<sqlx::Postgres>,
    allowed: &AllowedScopes,
    branch_column: &'static str,
    warehouse_column: &'static str,
    resource: Option<(&str, &'static str)>,
) {
    builder.push(" AND (");
    builder.push_bind(allowed.global);
    builder.push(format!(" OR {branch_column} = ANY("));
    builder.push_bind(allowed.branches.clone());
    builder.push(format!(") OR {warehouse_column} = ANY("));
    builder.push_bind(allowed.warehouses.clone());
    builder.push(")");
    if let Some((resource_type, id_column)) = resource {
        let ids: Vec<Uuid> = allowed
            .resources
            .iter()
            .filter(|(kind, _)| kind == resource_type)
            .map(|(_, id)| *id)
            .collect();
        builder.push(format!(" OR {id_column} = ANY("));
        builder.push_bind(ids);
        builder.push(")");
    }
    builder.push(")");
}

/// The actor currently holds `permission` at a scope covering `scope`.
pub(crate) fn holds(actor: &[EffectiveGrant], permission: Permission, scope: &Scope) -> bool {
    actor
        .iter()
        .any(|grant| grant.permission == permission && grant.scope.covers(scope))
}

/// Delegation rule: the actor may confer `permission` at `scope` until `until`
/// (`None` meaning indefinitely) only while holding it through a grant whose
/// scope covers it and which lasts at least as long. Temporary authority can
/// therefore never be turned into permanent or longer-lived authority.
pub(crate) fn may_delegate(
    actor: &[EffectiveGrant],
    permission: Permission,
    scope: &Scope,
    until: Option<DateTime<Utc>>,
) -> bool {
    actor.iter().any(|grant| {
        grant.permission == permission
            && grant.scope.covers(scope)
            && match (grant.expires_at, until) {
                (None, _) => true,
                (Some(_), None) => false,
                (Some(held), Some(wanted)) => held >= wanted,
            }
    })
}

/// An actor may administer another account only when every grant the target
/// holds is also delegable by the actor for as long as the target holds it,
/// so no one can take over, disable or rename a more privileged account.
pub(crate) fn dominates(actor: &[EffectiveGrant], target: &[EffectiveGrant]) -> bool {
    target
        .iter()
        .all(|grant| may_delegate(actor, grant.permission, &grant.scope, grant.expires_at))
}

/// Serializes every change that could remove the last administrator. Take this
/// lock before any other identity row lock to keep a single lock order.
pub(crate) async fn lock_administrator_role(
    connection: &mut PgConnection,
) -> Result<Uuid, ApplicationError> {
    sqlx::query_scalar(
        "SELECT id FROM identity_roles WHERE system_key = 'administrator' FOR UPDATE",
    )
    .fetch_optional(connection)
    .await
    .map_err(database)?
    .ok_or(ApplicationError::FailedPrecondition)
}

/// Call after applying a change, under `lock_administrator_role`.
pub(crate) async fn ensure_administrator_remains(
    connection: &mut PgConnection,
    administrator_role: Uuid,
) -> Result<(), ApplicationError> {
    let remaining: i64 = sqlx::query_scalar(
        "SELECT count(DISTINCT u.id) FROM identity_users u
         JOIN identity_role_assignments a ON a.user_id = u.id
         WHERE a.role_id = $1 AND a.revoked_at IS NULL AND a.expires_at IS NULL
           AND a.scope_kind = 'global' AND u.status = 'active'",
    )
    .bind(administrator_role)
    .fetch_one(connection)
    .await
    .map_err(database)?;
    if remaining == 0 {
        return Err(ApplicationError::FailedPrecondition);
    }
    Ok(())
}

/// Maps database failures without exposing them. Identity reports no unique
/// violation as a conflict here: commands that expect one check for it with
/// `is_unique_violation` and say which value is taken.
pub(crate) fn database(error: sqlx::Error) -> ApplicationError {
    vietstar_database::application_error(&error, "identity")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn grant(permission: Permission, scope: Scope) -> EffectiveGrant {
        EffectiveGrant {
            permission,
            scope,
            source: GrantSource::Direct { id: Uuid::nil() },
            expires_at: None,
        }
    }

    #[test]
    fn delegation_requires_the_same_permission_at_a_covering_scope() {
        let branch = Uuid::now_v7();
        let actor = [
            grant(Permission::UsersRead, Scope::Global),
            grant(Permission::RolesAssign, Scope::Branch(branch)),
        ];
        assert!(may_delegate(
            &actor,
            Permission::UsersRead,
            &Scope::Branch(branch),
            None
        ));
        assert!(may_delegate(
            &actor,
            Permission::RolesAssign,
            &Scope::Branch(branch),
            None
        ));
        assert!(!may_delegate(
            &actor,
            Permission::RolesAssign,
            &Scope::Global,
            None
        ));
        // A permission from one grant never borrows another grant's scope.
        assert!(!may_delegate(
            &actor,
            Permission::UsersCreate,
            &Scope::Global,
            None
        ));
        assert!(dominates(
            &actor,
            &[grant(Permission::UsersRead, Scope::Global)]
        ));
        assert!(!dominates(
            &actor,
            &[grant(Permission::AuditRead, Scope::Global)]
        ));
        assert!(dominates(&actor, &[]));
    }

    #[test]
    fn temporary_authority_cannot_outlive_itself() {
        let soon = Utc::now() + chrono::Duration::hours(1);
        let later = soon + chrono::Duration::hours(1);
        let actor = [EffectiveGrant {
            expires_at: Some(soon),
            ..grant(Permission::UsersRead, Scope::Global)
        }];
        assert!(may_delegate(
            &actor,
            Permission::UsersRead,
            &Scope::Global,
            Some(soon)
        ));
        assert!(!may_delegate(
            &actor,
            Permission::UsersRead,
            &Scope::Global,
            Some(later)
        ));
        assert!(!may_delegate(
            &actor,
            Permission::UsersRead,
            &Scope::Global,
            None
        ));
        assert!(holds(&actor, Permission::UsersRead, &Scope::Global));
        // Holding a permission temporarily does not dominate a permanent holder.
        assert!(!dominates(
            &actor,
            &[grant(Permission::UsersRead, Scope::Global)]
        ));
    }
}
