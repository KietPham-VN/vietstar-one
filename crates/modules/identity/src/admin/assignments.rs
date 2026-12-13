//! Assigning roles to users and removing those assignments.

use super::*;

impl Identity {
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
