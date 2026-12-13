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
    auth::{consume_tokens, issue_token},
    domain::{DisplayName, EmailAddress, Permission, Scope, UserId, Username},
    mail::{LinkMail, LinkPurpose},
    policy::{
        EffectiveGrant, Lock, Principal, database, dominates, effective_grants,
        ensure_administrator_remains, holds, lock_administrator_role, may_delegate,
        verify_principal,
    },
    session::{self, RevocationReason},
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

pub struct NewUser<'a> {
    pub username: &'a str,
    pub email: &'a str,
    pub display_name: &'a str,
}

impl Identity {
    /// Creates a pending account and emails it an activation link. Accounts
    /// never receive an initial password from an administrator.
    pub async fn create_user(
        &self,
        context: &ExecutionContext,
        input: NewUser<'_>,
        idempotency_key: Option<&str>,
    ) -> Result<UserView, ApplicationError> {
        let command = CreateUser {
            username: Username::parse(input.username)?,
            email: EmailAddress::parse(input.email)?,
            display_name: DisplayName::parse(input.display_name)?,
        };
        match idempotency_key.filter(|key| !key.is_empty()) {
            Some(key) => {
                let canonical = serde_json::to_vec(&[
                    command.username.as_str(),
                    command.email.as_str(),
                    command.display_name.as_str(),
                ])
                .map_err(|_| ApplicationError::Internal)?;
                self.execute_idempotent(context, command, key, &canonical)
                    .await
            }
            None => self.execute(context, command).await,
        }
    }

    pub async fn update_user(
        &self,
        context: &ExecutionContext,
        user_id: &str,
        expected_version: i64,
        email: &str,
        display_name: &str,
    ) -> Result<UserView, ApplicationError> {
        let command = UpdateUser {
            user: parse_id(user_id)?,
            expected_version,
            email: EmailAddress::parse(email)?,
            display_name: DisplayName::parse(display_name)?,
        };
        self.execute(context, command).await
    }

    /// Disabling revokes every session and outstanding link of the account.
    pub async fn set_user_enabled(
        &self,
        context: &ExecutionContext,
        user_id: &str,
        expected_version: i64,
        enabled: bool,
    ) -> Result<UserView, ApplicationError> {
        let command = SetUserEnabled {
            user: parse_id(user_id)?,
            expected_version,
            enabled,
        };
        self.execute(context, command).await
    }

    pub async fn revoke_user_sessions(
        &self,
        context: &ExecutionContext,
        user_id: &str,
    ) -> Result<u64, ApplicationError> {
        let user = parse_id(user_id)?;
        self.execute(context, RevokeUserSessions { user }).await
    }

    pub async fn create_role(
        &self,
        context: &ExecutionContext,
        name: &str,
        description: &str,
        codes: &[String],
        idempotency_key: Option<&str>,
    ) -> Result<RoleView, ApplicationError> {
        let command = CreateRole {
            name: role_name(name)?,
            description: role_description(description)?,
            permissions: parse_codes(codes)?,
        };
        match idempotency_key.filter(|key| !key.is_empty()) {
            Some(key) => {
                let codes: Vec<&str> = command.permissions.iter().map(|p| p.code()).collect();
                let canonical = serde_json::to_vec(&(&command.name, &command.description, codes))
                    .map_err(|_| ApplicationError::Internal)?;
                self.execute_idempotent(context, command, key, &canonical)
                    .await
            }
            None => self.execute(context, command).await,
        }
    }

    pub async fn update_role(
        &self,
        context: &ExecutionContext,
        role_id: &str,
        expected_version: i64,
        name: &str,
        description: &str,
        codes: &[String],
    ) -> Result<RoleView, ApplicationError> {
        let command = UpdateRole {
            role: parse_id(role_id)?,
            expected_version,
            name: role_name(name)?,
            description: role_description(description)?,
            permissions: parse_codes(codes)?,
        };
        self.execute(context, command).await
    }

    pub async fn delete_role(
        &self,
        context: &ExecutionContext,
        role_id: &str,
        expected_version: i64,
    ) -> Result<(), ApplicationError> {
        let command = DeleteRole {
            role: parse_id(role_id)?,
            expected_version,
        };
        self.execute(context, command).await
    }

    pub async fn assign_role(
        &self,
        context: &ExecutionContext,
        user_id: &str,
        role_id: &str,
        scope: Scope,
        expires_at: Option<DateTime<Utc>>,
    ) -> Result<AssignmentView, ApplicationError> {
        let command = AssignRole {
            user: parse_id(user_id)?,
            role: parse_id(role_id)?,
            scope,
            expires_at,
        };
        self.execute(context, command).await
    }

    pub async fn remove_role_assignment(
        &self,
        context: &ExecutionContext,
        assignment_id: &str,
    ) -> Result<(), ApplicationError> {
        let assignment = parse_id(assignment_id)?;
        self.execute(context, RemoveRoleAssignment { assignment })
            .await
    }

    pub async fn grant_permission(
        &self,
        context: &ExecutionContext,
        user_id: &str,
        code: &str,
        scope: Scope,
        expires_at: Option<DateTime<Utc>>,
    ) -> Result<GrantView, ApplicationError> {
        let command = GrantPermission {
            user: parse_id(user_id)?,
            permission: Permission::parse(code.trim()).ok_or(ApplicationError::InvalidInput)?,
            scope,
            expires_at,
        };
        self.execute(context, command).await
    }

    pub async fn revoke_permission(
        &self,
        context: &ExecutionContext,
        grant_id: &str,
    ) -> Result<(), ApplicationError> {
        let grant = parse_id(grant_id)?;
        self.execute(context, RevokePermission { grant }).await
    }
}

pub(crate) struct CreateUser {
    username: Username,
    email: EmailAddress,
    display_name: DisplayName,
}

command!(CreateUser, UserView, "identity.user.create");

impl<'t> CommandHandler<CreateUser, Tx<'t>> for Handlers<'_> {
    async fn authorize(
        &self,
        _: &CreateUser,
        context: &ExecutionContext,
        tx: &mut Tx<'t>,
    ) -> Result<(), ApplicationError> {
        let (_, grants) = actor(tx, context).await?;
        require(&grants, Permission::UsersCreate, &Scope::Global)
    }

    async fn handle(
        &self,
        command: CreateUser,
        context: &ExecutionContext,
        tx: &mut Tx<'t>,
        _: &mut PendingEvents,
    ) -> Result<UserView, ApplicationError> {
        let id = Uuid::now_v7();
        sqlx::query(
            "INSERT INTO identity_users (
                id, username, email, display_name, status, version, created_at, updated_at
             ) VALUES ($1, $2, $3, $4, 'pending_activation', 1, clock_timestamp(), clock_timestamp())",
        )
        .bind(id)
        .bind(command.username.as_str())
        .bind(command.email.as_str())
        .bind(command.display_name.as_str())
        .execute(tx.as_mut())
        .await
        .map_err(|error| {
            if is_unique_violation(&error) {
                ApplicationError::Conflict
            } else {
                database(error)
            }
        })?;
        let token = issue_token(
            tx.as_mut(),
            id,
            "activation",
            self.identity.config.tokens.activation,
        )
        .await?;
        audit(
            tx,
            context,
            actor_id(context),
            "identity.user.created",
            "identity.user",
            id,
        )
        .await?;
        self.queue_mail(LinkMail {
            to: command.email,
            display_name: command.display_name.as_str().to_owned(),
            purpose: LinkPurpose::Activation,
            token,
        });
        views::load_user(tx.as_mut(), id)
            .await?
            .ok_or(ApplicationError::Internal)
    }
}

pub(crate) struct UpdateUser {
    user: Uuid,
    expected_version: i64,
    email: EmailAddress,
    display_name: DisplayName,
}

command!(UpdateUser, UserView, "identity.user.update");

impl<'t> CommandHandler<UpdateUser, Tx<'t>> for Handlers<'_> {
    async fn authorize(
        &self,
        command: &UpdateUser,
        context: &ExecutionContext,
        tx: &mut Tx<'t>,
    ) -> Result<(), ApplicationError> {
        let (principal, grants) = actor(tx, context).await?;
        require(&grants, Permission::UsersUpdate, &Scope::Global)?;
        require_dominates(tx, principal, &grants, command.user).await
    }

    async fn handle(
        &self,
        command: UpdateUser,
        context: &ExecutionContext,
        tx: &mut Tx<'t>,
        _: &mut PendingEvents,
    ) -> Result<UserView, ApplicationError> {
        let current: Option<(String, String, i64)> = sqlx::query_as(
            "SELECT email, status, version FROM identity_users WHERE id = $1 FOR UPDATE",
        )
        .bind(command.user)
        .fetch_optional(tx.as_mut())
        .await
        .map_err(database)?;
        let (old_email, status, version) = current.ok_or(ApplicationError::NotFound)?;
        if version != command.expected_version {
            return Err(ApplicationError::ConcurrencyConflict);
        }
        sqlx::query(
            "UPDATE identity_users
             SET email = $2, display_name = $3, version = version + 1, updated_at = clock_timestamp()
             WHERE id = $1",
        )
        .bind(command.user)
        .bind(command.email.as_str())
        .bind(command.display_name.as_str())
        .execute(tx.as_mut())
        .await
        .map_err(|error| {
            if is_unique_violation(&error) {
                ApplicationError::Conflict
            } else {
                database(error)
            }
        })?;
        if old_email != command.email.as_str() {
            // Links already sent to the previous address stop working.
            consume_tokens(tx.as_mut(), command.user).await?;
            if status == "pending_activation" {
                let token = issue_token(
                    tx.as_mut(),
                    command.user,
                    "activation",
                    self.identity.config.tokens.activation,
                )
                .await?;
                self.queue_mail(LinkMail {
                    to: command.email.clone(),
                    display_name: command.display_name.as_str().to_owned(),
                    purpose: LinkPurpose::Activation,
                    token,
                });
            }
        }
        audit(
            tx,
            context,
            actor_id(context),
            "identity.user.updated",
            "identity.user",
            command.user,
        )
        .await?;
        views::load_user(tx.as_mut(), command.user)
            .await?
            .ok_or(ApplicationError::Internal)
    }
}

pub(crate) struct SetUserEnabled {
    user: Uuid,
    expected_version: i64,
    enabled: bool,
}

command!(SetUserEnabled, UserView, "identity.user.set_enabled");

impl<'t> CommandHandler<SetUserEnabled, Tx<'t>> for Handlers<'_> {
    async fn authorize(
        &self,
        command: &SetUserEnabled,
        context: &ExecutionContext,
        tx: &mut Tx<'t>,
    ) -> Result<(), ApplicationError> {
        // First lock in every administrator-reducing command; see policy.
        lock_administrator_role(tx.as_mut()).await?;
        let (principal, grants) = actor(tx, context).await?;
        require(&grants, Permission::UsersDisable, &Scope::Global)?;
        if !command.enabled && command.user == principal.user_id.as_uuid() {
            return Err(ApplicationError::FailedPrecondition);
        }
        require_dominates(tx, principal, &grants, command.user).await
    }

    async fn handle(
        &self,
        command: SetUserEnabled,
        context: &ExecutionContext,
        tx: &mut Tx<'t>,
        _: &mut PendingEvents,
    ) -> Result<UserView, ApplicationError> {
        let current: Option<(String, i64)> =
            sqlx::query_as("SELECT status, version FROM identity_users WHERE id = $1 FOR UPDATE")
                .bind(command.user)
                .fetch_optional(tx.as_mut())
                .await
                .map_err(database)?;
        let (status, version) = current.ok_or(ApplicationError::NotFound)?;
        if version != command.expected_version {
            return Err(ApplicationError::ConcurrencyConflict);
        }
        if (status == "disabled") != command.enabled {
            return Err(ApplicationError::FailedPrecondition);
        }
        let user = UserId::try_from(command.user).map_err(|_| ApplicationError::NotFound)?;
        let action = if command.enabled {
            sqlx::query(
                "UPDATE identity_users
                 SET status = CASE WHEN password_hash IS NULL THEN 'pending_activation' ELSE 'active' END,
                     version = version + 1, updated_at = clock_timestamp()
                 WHERE id = $1",
            )
            .bind(command.user)
            .execute(tx.as_mut())
            .await
            .map_err(database)?;
            "identity.user.enabled"
        } else {
            sqlx::query(
                "UPDATE identity_users
                 SET status = 'disabled', version = version + 1, updated_at = clock_timestamp()
                 WHERE id = $1",
            )
            .bind(command.user)
            .execute(tx.as_mut())
            .await
            .map_err(database)?;
            session::revoke_all(tx.as_mut(), user, None, RevocationReason::AccountDisabled).await?;
            consume_tokens(tx.as_mut(), command.user).await?;
            let administrator = lock_administrator_role(tx.as_mut()).await?;
            ensure_administrator_remains(tx.as_mut(), administrator).await?;
            "identity.user.disabled"
        };
        audit(
            tx,
            context,
            actor_id(context),
            action,
            "identity.user",
            command.user,
        )
        .await?;
        views::load_user(tx.as_mut(), command.user)
            .await?
            .ok_or(ApplicationError::Internal)
    }
}

pub(crate) struct RevokeUserSessions {
    user: Uuid,
}

command!(RevokeUserSessions, u64, "identity.sessions.revoke_user");

impl<'t> CommandHandler<RevokeUserSessions, Tx<'t>> for Handlers<'_> {
    async fn authorize(
        &self,
        command: &RevokeUserSessions,
        context: &ExecutionContext,
        tx: &mut Tx<'t>,
    ) -> Result<(), ApplicationError> {
        let (principal, grants) = actor(tx, context).await?;
        require(&grants, Permission::SessionsRevoke, &Scope::Global)?;
        require_dominates(tx, principal, &grants, command.user).await
    }

    async fn handle(
        &self,
        command: RevokeUserSessions,
        context: &ExecutionContext,
        tx: &mut Tx<'t>,
        _: &mut PendingEvents,
    ) -> Result<u64, ApplicationError> {
        let user = UserId::try_from(command.user).map_err(|_| ApplicationError::NotFound)?;
        let revoked =
            session::revoke_all(tx.as_mut(), user, None, RevocationReason::RevokedByAdmin).await?;
        audit(
            tx,
            context,
            actor_id(context),
            "identity.sessions.revoked",
            "identity.user",
            command.user,
        )
        .await?;
        Ok(revoked)
    }
}

pub(crate) struct CreateRole {
    name: String,
    description: String,
    permissions: Vec<Permission>,
}

command!(CreateRole, RoleView, "identity.role.create");

impl<'t> CommandHandler<CreateRole, Tx<'t>> for Handlers<'_> {
    async fn authorize(
        &self,
        command: &CreateRole,
        context: &ExecutionContext,
        tx: &mut Tx<'t>,
    ) -> Result<(), ApplicationError> {
        let (_, grants) = actor(tx, context).await?;
        require(&grants, Permission::RolesCreate, &Scope::Global)?;
        // Roles never expire, so their permissions must be held permanently.
        for permission in &command.permissions {
            require_delegable(&grants, *permission, &Scope::Global, None)?;
        }
        Ok(())
    }

    async fn handle(
        &self,
        command: CreateRole,
        context: &ExecutionContext,
        tx: &mut Tx<'t>,
        _: &mut PendingEvents,
    ) -> Result<RoleView, ApplicationError> {
        let id = Uuid::now_v7();
        sqlx::query(
            "INSERT INTO identity_roles (id, name, description, version, created_at, updated_at)
             VALUES ($1, $2, $3, 1, clock_timestamp(), clock_timestamp())",
        )
        .bind(id)
        .bind(&command.name)
        .bind(&command.description)
        .execute(tx.as_mut())
        .await
        .map_err(|error| {
            if is_unique_violation(&error) {
                ApplicationError::Conflict
            } else {
                database(error)
            }
        })?;
        set_role_permissions(tx, id, &command.permissions).await?;
        audit(
            tx,
            context,
            actor_id(context),
            "identity.role.created",
            "identity.role",
            id,
        )
        .await?;
        views::load_role(tx.as_mut(), id)
            .await?
            .ok_or(ApplicationError::Internal)
    }
}

async fn set_role_permissions(
    tx: &mut Tx<'_>,
    role: Uuid,
    permissions: &[Permission],
) -> Result<(), ApplicationError> {
    let codes: Vec<&str> = permissions.iter().map(|p| p.code()).collect();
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
         SELECT $1, code FROM unnest($2::text[]) AS code
         ON CONFLICT DO NOTHING",
    )
    .bind(role)
    .bind(&codes)
    .execute(tx.as_mut())
    .await
    .map_err(database)?;
    Ok(())
}

pub(crate) struct UpdateRole {
    role: Uuid,
    expected_version: i64,
    name: String,
    description: String,
    permissions: Vec<Permission>,
}

command!(UpdateRole, RoleView, "identity.role.update");

impl<'t> CommandHandler<UpdateRole, Tx<'t>> for Handlers<'_> {
    async fn authorize(
        &self,
        command: &UpdateRole,
        context: &ExecutionContext,
        tx: &mut Tx<'t>,
    ) -> Result<(), ApplicationError> {
        let (_, grants) = actor(tx, context).await?;
        require(&grants, Permission::RolesUpdate, &Scope::Global)?;
        let role = views::load_role(tx.as_mut(), command.role)
            .await?
            .ok_or(ApplicationError::NotFound)?;
        if role.system {
            return Err(ApplicationError::FailedPrecondition);
        }
        // Changing a role changes every holder's access, so both the removed
        // and the added permissions must be within the actor's own authority.
        for permission in codes_of(&role).iter().chain(&command.permissions) {
            require_delegable(&grants, *permission, &Scope::Global, None)?;
        }
        Ok(())
    }

    async fn handle(
        &self,
        command: UpdateRole,
        context: &ExecutionContext,
        tx: &mut Tx<'t>,
        _: &mut PendingEvents,
    ) -> Result<RoleView, ApplicationError> {
        let current: Option<(i64, bool)> = sqlx::query_as(
            "SELECT version, system_key IS NOT NULL FROM identity_roles
             WHERE id = $1 AND deleted_at IS NULL FOR UPDATE",
        )
        .bind(command.role)
        .fetch_optional(tx.as_mut())
        .await
        .map_err(database)?;
        let (version, system) = current.ok_or(ApplicationError::NotFound)?;
        if system {
            return Err(ApplicationError::FailedPrecondition);
        }
        if version != command.expected_version {
            return Err(ApplicationError::ConcurrencyConflict);
        }
        // Permissions present at authorization must still be the ones replaced.
        let role = views::load_role(tx.as_mut(), command.role)
            .await?
            .ok_or(ApplicationError::NotFound)?;
        let (_, grants) = actor(tx, context).await?;
        for permission in codes_of(&role) {
            require_delegable(&grants, permission, &Scope::Global, None)?;
        }
        sqlx::query(
            "UPDATE identity_roles
             SET name = $2, description = $3, version = version + 1, updated_at = clock_timestamp()
             WHERE id = $1",
        )
        .bind(command.role)
        .bind(&command.name)
        .bind(&command.description)
        .execute(tx.as_mut())
        .await
        .map_err(|error| {
            if is_unique_violation(&error) {
                ApplicationError::Conflict
            } else {
                database(error)
            }
        })?;
        set_role_permissions(tx, command.role, &command.permissions).await?;
        audit(
            tx,
            context,
            actor_id(context),
            "identity.role.updated",
            "identity.role",
            command.role,
        )
        .await?;
        views::load_role(tx.as_mut(), command.role)
            .await?
            .ok_or(ApplicationError::Internal)
    }
}

pub(crate) struct DeleteRole {
    role: Uuid,
    expected_version: i64,
}

command!(DeleteRole, (), "identity.role.delete");

impl<'t> CommandHandler<DeleteRole, Tx<'t>> for Handlers<'_> {
    async fn authorize(
        &self,
        _: &DeleteRole,
        context: &ExecutionContext,
        tx: &mut Tx<'t>,
    ) -> Result<(), ApplicationError> {
        let (_, grants) = actor(tx, context).await?;
        require(&grants, Permission::RolesDelete, &Scope::Global)
    }

    async fn handle(
        &self,
        command: DeleteRole,
        context: &ExecutionContext,
        tx: &mut Tx<'t>,
        _: &mut PendingEvents,
    ) -> Result<(), ApplicationError> {
        let current: Option<(i64, bool)> = sqlx::query_as(
            "SELECT version, system_key IS NOT NULL FROM identity_roles
             WHERE id = $1 AND deleted_at IS NULL FOR UPDATE",
        )
        .bind(command.role)
        .fetch_optional(tx.as_mut())
        .await
        .map_err(database)?;
        let (version, system) = current.ok_or(ApplicationError::NotFound)?;
        if system {
            return Err(ApplicationError::FailedPrecondition);
        }
        if version != command.expected_version {
            return Err(ApplicationError::ConcurrencyConflict);
        }
        let assigned: bool = sqlx::query_scalar(
            "SELECT EXISTS (SELECT 1 FROM identity_role_assignments
                            WHERE role_id = $1 AND revoked_at IS NULL)",
        )
        .bind(command.role)
        .fetch_one(tx.as_mut())
        .await
        .map_err(database)?;
        if assigned {
            return Err(ApplicationError::FailedPrecondition);
        }
        sqlx::query(
            "UPDATE identity_roles
             SET deleted_at = clock_timestamp(), version = version + 1, updated_at = clock_timestamp()
             WHERE id = $1",
        )
        .bind(command.role)
        .execute(tx.as_mut())
        .await
        .map_err(database)?;
        audit(
            tx,
            context,
            actor_id(context),
            "identity.role.deleted",
            "identity.role",
            command.role,
        )
        .await
    }
}

pub(crate) struct AssignRole {
    user: Uuid,
    role: Uuid,
    scope: Scope,
    expires_at: Option<DateTime<Utc>>,
}

impl Command for AssignRole {
    type Output = AssignmentView;
    const NAME: &'static str = "identity.role.assign";

    fn validate(&self) -> Result<(), ApplicationError> {
        validate_expiry(self.expires_at)
    }
}

impl<'t> CommandHandler<AssignRole, Tx<'t>> for Handlers<'_> {
    async fn authorize(
        &self,
        command: &AssignRole,
        context: &ExecutionContext,
        tx: &mut Tx<'t>,
    ) -> Result<(), ApplicationError> {
        // Same lock order as the commands that remove administrators.
        sqlx::query("SELECT 1 FROM identity_roles WHERE system_key = 'administrator' FOR SHARE")
            .execute(tx.as_mut())
            .await
            .map_err(database)?;
        let (principal, grants) = actor(tx, context).await?;
        require(&grants, Permission::RolesAssign, &command.scope)?;
        require_other(principal, command.user)?;
        // Locks the role so its permissions cannot grow before commit.
        let system: Option<bool> = sqlx::query_scalar(
            "SELECT system_key IS NOT NULL FROM identity_roles
             WHERE id = $1 AND deleted_at IS NULL FOR SHARE",
        )
        .bind(command.role)
        .fetch_optional(tx.as_mut())
        .await
        .map_err(database)?;
        let system = system.ok_or(ApplicationError::NotFound)?;
        let role = views::load_role(tx.as_mut(), command.role)
            .await?
            .ok_or(ApplicationError::NotFound)?;
        for permission in codes_of(&role) {
            require_delegable(&grants, permission, &command.scope, command.expires_at)?;
        }
        if system && (command.scope != Scope::Global || command.expires_at.is_some()) {
            return Err(ApplicationError::InvalidInput);
        }
        if !self
            .identity
            .scopes
            .contains(tx.as_mut(), &command.scope)
            .await?
        {
            return Err(ApplicationError::InvalidInput);
        }
        require_user_exists(tx, command.user).await.map(|_| ())
    }

    async fn handle(
        &self,
        command: AssignRole,
        context: &ExecutionContext,
        tx: &mut Tx<'t>,
        _: &mut PendingEvents,
    ) -> Result<AssignmentView, ApplicationError> {
        retire_expired(tx, command.user).await?;
        let id = Uuid::now_v7();
        let (kind, kind_type, scope_id) = command.scope.to_db();
        sqlx::query(
            "INSERT INTO identity_role_assignments (
                id, user_id, role_id, scope_kind, scope_type, scope_id, granted_by, granted_at, expires_at
             ) VALUES ($1, $2, $3, $4, $5, $6, $7, clock_timestamp(), $8)",
        )
        .bind(id)
        .bind(command.user)
        .bind(command.role)
        .bind(kind)
        .bind(kind_type)
        .bind(scope_id)
        .bind(actor_id(context))
        .bind(command.expires_at)
        .execute(tx.as_mut())
        .await
        .map_err(|error| {
            if is_unique_violation(&error) {
                ApplicationError::Conflict
            } else {
                database(error)
            }
        })?;
        audit(
            tx,
            context,
            actor_id(context),
            "identity.role.assigned",
            "identity.role_assignment",
            id,
        )
        .await?;
        views::load_assignment(tx.as_mut(), id)
            .await?
            .ok_or(ApplicationError::Internal)
    }
}

pub(crate) struct RemoveRoleAssignment {
    assignment: Uuid,
}

command!(RemoveRoleAssignment, (), "identity.role.unassign");

impl<'t> CommandHandler<RemoveRoleAssignment, Tx<'t>> for Handlers<'_> {
    async fn authorize(
        &self,
        command: &RemoveRoleAssignment,
        context: &ExecutionContext,
        tx: &mut Tx<'t>,
    ) -> Result<(), ApplicationError> {
        lock_administrator_role(tx.as_mut()).await?;
        let (principal, grants) = actor(tx, context).await?;
        require_any_scope(&grants, Permission::RolesAssign)?;
        let assignment = views::load_assignment(tx.as_mut(), command.assignment)
            .await?
            .ok_or(ApplicationError::NotFound)?;
        require(&grants, Permission::RolesAssign, &assignment.scope)?;
        let role = views::load_role(tx.as_mut(), assignment.role_id)
            .await?
            .ok_or(ApplicationError::NotFound)?;
        require_may_remove(
            tx,
            principal,
            &grants,
            assignment.user_id,
            &codes_of(&role),
            &assignment.scope,
            assignment.expires_at,
        )
        .await
    }

    async fn handle(
        &self,
        command: RemoveRoleAssignment,
        context: &ExecutionContext,
        tx: &mut Tx<'t>,
        _: &mut PendingEvents,
    ) -> Result<(), ApplicationError> {
        let removed = sqlx::query(
            "UPDATE identity_role_assignments
             SET revoked_at = clock_timestamp(), revoked_by = $2
             WHERE id = $1 AND revoked_at IS NULL",
        )
        .bind(command.assignment)
        .bind(actor_id(context))
        .execute(tx.as_mut())
        .await
        .map_err(database)?;
        if removed.rows_affected() != 1 {
            return Err(ApplicationError::NotFound);
        }
        let administrator = lock_administrator_role(tx.as_mut()).await?;
        ensure_administrator_remains(tx.as_mut(), administrator).await?;
        audit(
            tx,
            context,
            actor_id(context),
            "identity.role.unassigned",
            "identity.role_assignment",
            command.assignment,
        )
        .await
    }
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

pub(crate) struct GrantPermission {
    user: Uuid,
    permission: Permission,
    scope: Scope,
    expires_at: Option<DateTime<Utc>>,
}

impl Command for GrantPermission {
    type Output = GrantView;
    const NAME: &'static str = "identity.permission.grant";

    fn validate(&self) -> Result<(), ApplicationError> {
        validate_expiry(self.expires_at)
    }
}

impl<'t> CommandHandler<GrantPermission, Tx<'t>> for Handlers<'_> {
    async fn authorize(
        &self,
        command: &GrantPermission,
        context: &ExecutionContext,
        tx: &mut Tx<'t>,
    ) -> Result<(), ApplicationError> {
        let (principal, grants) = actor(tx, context).await?;
        require(&grants, Permission::PermissionsGrant, &command.scope)?;
        require_other(principal, command.user)?;
        require_delegable(
            &grants,
            command.permission,
            &command.scope,
            command.expires_at,
        )?;
        if !self
            .identity
            .scopes
            .contains(tx.as_mut(), &command.scope)
            .await?
        {
            return Err(ApplicationError::InvalidInput);
        }
        require_user_exists(tx, command.user).await.map(|_| ())
    }

    async fn handle(
        &self,
        command: GrantPermission,
        context: &ExecutionContext,
        tx: &mut Tx<'t>,
        _: &mut PendingEvents,
    ) -> Result<GrantView, ApplicationError> {
        retire_expired(tx, command.user).await?;
        let id = Uuid::now_v7();
        let (kind, kind_type, scope_id) = command.scope.to_db();
        sqlx::query(
            "INSERT INTO identity_permission_grants (
                id, user_id, permission_code, scope_kind, scope_type, scope_id, granted_by,
                granted_at, expires_at
             ) VALUES ($1, $2, $3, $4, $5, $6, $7, clock_timestamp(), $8)",
        )
        .bind(id)
        .bind(command.user)
        .bind(command.permission.code())
        .bind(kind)
        .bind(kind_type)
        .bind(scope_id)
        .bind(actor_id(context))
        .bind(command.expires_at)
        .execute(tx.as_mut())
        .await
        .map_err(|error| {
            if is_unique_violation(&error) {
                ApplicationError::Conflict
            } else {
                database(error)
            }
        })?;
        audit(
            tx,
            context,
            actor_id(context),
            "identity.permission.granted",
            "identity.permission_grant",
            id,
        )
        .await?;
        views::load_grant(tx.as_mut(), id)
            .await?
            .ok_or(ApplicationError::Internal)
    }
}

pub(crate) struct RevokePermission {
    grant: Uuid,
}

command!(RevokePermission, (), "identity.permission.revoke");

impl<'t> CommandHandler<RevokePermission, Tx<'t>> for Handlers<'_> {
    async fn authorize(
        &self,
        command: &RevokePermission,
        context: &ExecutionContext,
        tx: &mut Tx<'t>,
    ) -> Result<(), ApplicationError> {
        let (principal, grants) = actor(tx, context).await?;
        require_any_scope(&grants, Permission::PermissionsRevoke)?;
        let grant = views::load_grant(tx.as_mut(), command.grant)
            .await?
            .ok_or(ApplicationError::NotFound)?;
        require(&grants, Permission::PermissionsRevoke, &grant.scope)?;
        // A grant of a code outside the catalog confers nothing, so only the
        // holder's dominance is checked for it.
        let permissions: Vec<Permission> = Permission::parse(&grant.code).into_iter().collect();
        require_may_remove(
            tx,
            principal,
            &grants,
            grant.user_id,
            &permissions,
            &grant.scope,
            grant.expires_at,
        )
        .await
    }

    async fn handle(
        &self,
        command: RevokePermission,
        context: &ExecutionContext,
        tx: &mut Tx<'t>,
        _: &mut PendingEvents,
    ) -> Result<(), ApplicationError> {
        let revoked = sqlx::query(
            "UPDATE identity_permission_grants
             SET revoked_at = clock_timestamp(), revoked_by = $2
             WHERE id = $1 AND revoked_at IS NULL",
        )
        .bind(command.grant)
        .bind(actor_id(context))
        .execute(tx.as_mut())
        .await
        .map_err(database)?;
        if revoked.rows_affected() != 1 {
            return Err(ApplicationError::NotFound);
        }
        audit(
            tx,
            context,
            actor_id(context),
            "identity.permission.revoked",
            "identity.permission_grant",
            command.grant,
        )
        .await
    }
}
