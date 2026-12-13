//! Permissions granted directly to a user, and their revocation.

use super::*;

impl Identity {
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
