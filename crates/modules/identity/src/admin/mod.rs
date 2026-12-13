//! Administrative commands: users, roles, assignments, direct grants and
//! session revocation.
//!
//! Every command authorizes inside its own transaction, locking the grants it
//! relies on. Delegation never exceeds the actor's own authority: conferring a
//! permission at a scope, or removing it from someone else, requires holding it
//! at a covering scope for at least as long, and administering another account
//! requires holding everything it holds.

use vietstar_database::is_unique_violation;

use crate::{
    AssignmentView, GrantView, Handlers, Identity, RoleView, Tx, UserView, actor_id, audit,
    domain::{DisplayName, EmailAddress, Permission, Scope, UserId, Username},
    mail::{LinkMail, LinkPurpose},
    policy::{
        EffectiveGrant, Lock, Principal, database, dominates, effective_grants,
        ensure_administrator_remains, holds, lock_administrator_role, may_delegate,
        verify_principal,
    },
    session::{self, RevocationReason},
    tokens::{consume_tokens, issue_token},
    views,
};
use chrono::{DateTime, Utc};
use uuid::Uuid;
use vietstar_application::{ApplicationError, Command, CommandHandler, PendingEvents};
use vietstar_shared_kernel::ExecutionContext;

const MAX_ROLE_PERMISSIONS: usize = 100;
const MAX_GRANT_LIFETIME_DAYS: i64 = 5 * 366;

fn parse_id(value: &str) -> Result<Uuid, ApplicationError> {
    Uuid::try_parse(value.trim()).map_err(|_| ApplicationError::InvalidInput)
}

fn parse_codes(codes: &[String]) -> Result<Vec<Permission>, ApplicationError> {
    if codes.len() > MAX_ROLE_PERMISSIONS {
        return Err(ApplicationError::InvalidInput);
    }
    let mut parsed = codes
        .iter()
        .map(|code| Permission::parse(code.trim()).ok_or(ApplicationError::InvalidInput))
        .collect::<Result<Vec<_>, _>>()?;
    parsed.sort_unstable();
    parsed.dedup();
    Ok(parsed)
}

fn role_name(value: &str) -> Result<String, ApplicationError> {
    let value = value.trim();
    let valid = (1..=100).contains(&value.chars().count()) && !value.chars().any(char::is_control);
    valid
        .then(|| value.to_owned())
        .ok_or(ApplicationError::InvalidInput)
}

fn role_description(value: &str) -> Result<String, ApplicationError> {
    let value = value.trim();
    let valid = value.chars().count() <= 500 && !value.chars().any(|c| c.is_control() && c != '\n');
    valid
        .then(|| value.to_owned())
        .ok_or(ApplicationError::InvalidInput)
}

fn validate_expiry(expires_at: Option<DateTime<Utc>>) -> Result<(), ApplicationError> {
    let now = Utc::now();
    match expires_at {
        Some(at) if at <= now || at > now + chrono::Duration::days(MAX_GRANT_LIFETIME_DAYS) => {
            Err(ApplicationError::InvalidInput)
        }
        _ => Ok(()),
    }
}

fn codes_of(role: &RoleView) -> Vec<Permission> {
    role.permission_codes
        .iter()
        .filter_map(|code| Permission::parse(code))
        .collect()
}

/// Verifies the caller's session and locks and returns all of its grants.
async fn actor(
    tx: &mut Tx<'_>,
    context: &ExecutionContext,
) -> Result<(Principal, Vec<EffectiveGrant>), ApplicationError> {
    let principal = Principal::from_context(context)?;
    verify_principal(tx.as_mut(), principal, Lock::Shared).await?;
    let grants = effective_grants(tx.as_mut(), principal.user_id, Lock::Shared).await?;
    Ok((principal, grants))
}

fn require(
    grants: &[EffectiveGrant],
    permission: Permission,
    scope: &Scope,
) -> Result<(), ApplicationError> {
    holds(grants, permission, scope)
        .then_some(())
        .ok_or(ApplicationError::PermissionDenied)
}

/// Conferring a permission requires holding it at a covering scope for at
/// least as long as it is conferred.
fn require_delegable(
    grants: &[EffectiveGrant],
    permission: Permission,
    scope: &Scope,
    until: Option<DateTime<Utc>>,
) -> Result<(), ApplicationError> {
    may_delegate(grants, permission, scope, until)
        .then_some(())
        .ok_or(ApplicationError::PermissionDenied)
}

/// Nobody confers access on themselves, even within their own authority.
fn require_other(actor: Principal, user: Uuid) -> Result<(), ApplicationError> {
    (actor.user_id.as_uuid() != user)
        .then_some(())
        .ok_or(ApplicationError::PermissionDenied)
}

/// Clears the user's expired assignments or grants out of the live uniqueness
/// key, so the same access can be conferred again after it lapses.
async fn retire_expired(tx: &mut Tx<'_>, user: Uuid) -> Result<(), ApplicationError> {
    for statement in [
        "UPDATE identity_role_assignments SET revoked_at = expires_at
         WHERE user_id = $1 AND revoked_at IS NULL AND expires_at <= clock_timestamp()",
        "UPDATE identity_permission_grants SET revoked_at = expires_at
         WHERE user_id = $1 AND revoked_at IS NULL AND expires_at <= clock_timestamp()",
    ] {
        sqlx::query(statement)
            .bind(user)
            .execute(tx.as_mut())
            .await
            .map_err(database)?;
    }
    Ok(())
}

async fn require_user_exists(tx: &mut Tx<'_>, user: Uuid) -> Result<UserId, ApplicationError> {
    let exists: Option<bool> = sqlx::query_scalar("SELECT true FROM identity_users WHERE id = $1")
        .bind(user)
        .fetch_optional(tx.as_mut())
        .await
        .map_err(database)?;
    exists.ok_or(ApplicationError::NotFound)?;
    UserId::try_from(user).map_err(|_| ApplicationError::NotFound)
}

/// Locks the live roles assigned to `user` (`FOR SHARE`, in ID order), so a
/// concurrent `UpdateRole`, which locks its role `FOR UPDATE`, cannot add
/// permissions to them before this transaction commits.
async fn lock_roles_of(tx: &mut Tx<'_>, user: Uuid) -> Result<(), ApplicationError> {
    sqlx::query(
        "SELECT 1 FROM identity_roles
         WHERE deleted_at IS NULL AND id IN (
            SELECT role_id FROM identity_role_assignments
            WHERE user_id = $1 AND revoked_at IS NULL
         )
         ORDER BY id FOR SHARE",
    )
    .bind(user)
    .execute(tx.as_mut())
    .await
    .map_err(database)?;
    Ok(())
}

/// Administering another account requires holding everything it holds.
async fn require_dominates(
    tx: &mut Tx<'_>,
    actor: Principal,
    actor_grants: &[EffectiveGrant],
    target: Uuid,
) -> Result<(), ApplicationError> {
    let target = require_user_exists(tx, target).await?;
    if target == actor.user_id {
        return Ok(());
    }
    // The target's grants must not grow between this check and commit:
    // - its roles are locked before its row, the order in which the commands
    //   that remove administrators lock the Administrator role and then users;
    // - locking its row blocks new assignments and grants to it (their foreign
    //   keys need KEY SHARE);
    // - its roles are locked again under the row lock, covering any role
    //   assigned in between, so `UpdateRole` cannot widen them.
    lock_roles_of(tx, target.as_uuid()).await?;
    sqlx::query("SELECT 1 FROM identity_users WHERE id = $1 FOR UPDATE")
        .bind(target.as_uuid())
        .execute(tx.as_mut())
        .await
        .map_err(database)?;
    lock_roles_of(tx, target.as_uuid()).await?;
    let target_grants = effective_grants(tx.as_mut(), target, Lock::None).await?;
    dominates(actor_grants, &target_grants)
        .then_some(())
        .ok_or(ApplicationError::PermissionDenied)
}

/// Removing access follows the same rules as conferring it (ADR 0003): from
/// another user, the actor must be able to delegate each removed permission at
/// its scope for as long as it was held (`may_delegate`) and must dominate the
/// holder, so temporary or partial authority cannot strip a more privileged
/// account. Giving up one's own access needs only that the actor holds it at
/// that scope; the last-administrator check still applies.
async fn require_may_remove(
    tx: &mut Tx<'_>,
    actor: Principal,
    grants: &[EffectiveGrant],
    holder: Uuid,
    permissions: &[Permission],
    scope: &Scope,
    held_until: Option<DateTime<Utc>>,
) -> Result<(), ApplicationError> {
    if actor.user_id.as_uuid() == holder {
        for permission in permissions {
            require(grants, *permission, scope)?;
        }
        return Ok(());
    }
    for permission in permissions {
        require_delegable(grants, *permission, scope, held_until)?;
    }
    require_dominates(tx, actor, grants, holder).await
}

/// Lets a scoped holder see that the permission exists before the scope check,
/// so callers without it get `PermissionDenied` rather than `NotFound`.
fn require_any_scope(
    grants: &[EffectiveGrant],
    permission: Permission,
) -> Result<(), ApplicationError> {
    grants
        .iter()
        .any(|grant| grant.permission == permission)
        .then_some(())
        .ok_or(ApplicationError::PermissionDenied)
}

macro_rules! command {
    ($ty:ty, $output:ty, $name:literal) => {
        impl Command for $ty {
            type Output = $output;
            const NAME: &'static str = $name;

            fn validate(&self) -> Result<(), ApplicationError> {
                Ok(())
            }
        }
    };
}

mod assignments;
mod grants;
mod roles;
mod users;

pub use users::NewUser;
