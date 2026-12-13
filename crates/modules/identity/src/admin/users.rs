//! User accounts: creation with an activation link, profile changes,
//! enabling and disabling, and revoking a user's sessions.

use super::*;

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
