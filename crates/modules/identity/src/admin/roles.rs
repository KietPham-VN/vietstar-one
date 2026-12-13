//! Roles and the permissions they bundle.

use super::*;

impl Identity {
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
