//! Changing a password, password reset links and account activation.

use super::*;

impl Identity {
    /// Changes the caller's password after verifying the current one, revokes
    /// all of the caller's sessions and returns a fresh session of the same kind.
    pub async fn change_password(
        &self,
        context: &ExecutionContext,
        current_password: &str,
        new_password: &str,
        client: &ClientInfo,
    ) -> Result<NewSession, ApplicationError> {
        let principal = Principal::from_context(context)?;
        let mut connection = self.pool.acquire().await.map_err(database)?;
        verify_principal(&mut connection, principal, Lock::None).await?;
        let account: Account = sqlx::query_as(concat!(account_select!(), " WHERE id = $1"))
            .bind(principal.user_id.as_uuid())
            .fetch_one(&mut *connection)
            .await
            .map_err(database)?;
        drop(connection);
        let user_key = user_key(Some(account.id), &account.username);
        throttle::reserve(&self.pool, Bucket::LoginAccount, &account.username).await?;
        throttle::reserve(&self.pool, Bucket::LoginUser, &user_key).await?;
        let current = Password::candidate(current_password)
            .map_err(|_| ApplicationError::PermissionDenied)?;
        let verified = self
            .hasher
            .verify(current, account.password_hash.clone())
            .await?;
        if !verified.valid {
            return Err(ApplicationError::PermissionDenied);
        }
        let new_password = Password::new_secret(
            new_password,
            &[&account.username, &account.email, &account.display_name],
        )
        .map_err(|_| ApplicationError::InvalidInput)?;
        let new_hash = self.hasher.hash(new_password).await?;
        let session = self
            .execute(
                context,
                ChangePassword {
                    expected_hash: account.password_hash.unwrap_or_default(),
                    new_hash,
                    client: client.clone(),
                },
            )
            .await?;
        throttle::clear_after_commit(&self.pool, Bucket::LoginAccount, &account.username).await;
        throttle::clear_after_commit(&self.pool, Bucket::LoginUser, &user_key).await;
        Ok(session)
    }

    /// Always succeeds for well-formed requests, whether or not the account
    /// exists. Active accounts receive a reset link and pending accounts a new
    /// activation link; disabled accounts receive nothing. Links already sent
    /// stay valid until they expire or one of them is redeemed, so an anonymous
    /// request cannot invalidate a link its owner is about to use.
    pub async fn request_password_reset(
        &self,
        context: &ExecutionContext,
        identifier: &str,
        client: &ClientInfo,
    ) -> Result<(), ApplicationError> {
        let parsed = LoginIdentifier::parse(identifier).ok();
        let account_key = account_key(identifier, parsed.as_ref());
        let source = source_key(client);
        // One source exhausts its own small allowance for an account long
        // before the account-wide ceiling, which only bounds mail volume.
        let pair = format!("{account_key}\u{0}{source}");
        throttle::reserve(&self.pool, Bucket::ResetAccountSource, &pair).await?;
        throttle::reserve(&self.pool, Bucket::ResetAccount, &account_key).await?;
        throttle::reserve(&self.pool, Bucket::ResetSource, &source).await?;
        let Some(identifier) = parsed else {
            return Ok(());
        };
        // The lookup, token issuance, audit and mail run after the response is
        // decided, so the response time does not reveal whether the account
        // exists. When too much such work is in flight the request is dropped
        // and logged; the response is the same either way.
        let identity = self.clone();
        let context = *context;
        self.background.spawn("password reset link", async move {
            if let Err(error) = identity.send_reset_link(&context, identifier).await {
                tracing::error!(?error, "password reset request could not be completed");
            }
        });
        Ok(())
    }

    async fn send_reset_link(
        &self,
        context: &ExecutionContext,
        identifier: LoginIdentifier,
    ) -> Result<(), ApplicationError> {
        let tokens = self.config.tokens;
        let mail = {
            let mut db_tx = crate::begin(&self.pool).await?;
            let result: Result<_, ApplicationError> = async {
                let tx = &mut db_tx;
                let Some(account) = find_account(tx.as_mut(), &identifier).await? else {
                    return Ok(None);
                };
                let (purpose, lifetime, link) = match account.status.as_str() {
                    "active" => ("reset", tokens.password_reset, LinkPurpose::PasswordReset),
                    "pending_activation" => {
                        ("activation", tokens.activation, LinkPurpose::Activation)
                    }
                    _ => return Ok(None),
                };
                let token = issue_token(tx.as_mut(), account.id, purpose, lifetime).await?;
                audit(
                    tx,
                    context,
                    None,
                    "identity.password_reset.requested",
                    "identity.user",
                    account.id,
                )
                .await?;
                Ok(Some(LinkMail {
                    to: crate::domain::EmailAddress::parse(&account.email)?,
                    display_name: account.display_name,
                    purpose: link,
                    token,
                }))
            }
            .await;
            crate::settle(db_tx, result).await
        }?;
        if let Some(mail) = mail {
            self.mail.deliver(mail);
        }
        Ok(())
    }

    pub async fn complete_password_reset(
        &self,
        context: &ExecutionContext,
        token: &str,
        new_password: &str,
    ) -> Result<(), ApplicationError> {
        self.redeem(context, TokenPurpose::Reset, token, new_password)
            .await
    }

    pub async fn activate_account(
        &self,
        context: &ExecutionContext,
        token: &str,
        new_password: &str,
    ) -> Result<(), ApplicationError> {
        self.redeem(context, TokenPurpose::Activation, token, new_password)
            .await
    }

    /// Invalid, expired, used and wrong-purpose tokens all fail with the same
    /// `FailedPrecondition`; a password rejected by policy is `InvalidInput`. Consumption is a single conditional UPDATE, so a token
    /// can be redeemed at most once even under concurrent requests.
    async fn redeem(
        &self,
        context: &ExecutionContext,
        purpose: TokenPurpose,
        token: &str,
        new_password: &str,
    ) -> Result<(), ApplicationError> {
        let token = SecretToken::parse(token).ok_or(ApplicationError::FailedPrecondition)?;
        let account: Option<Account> = sqlx::query_as(
            "SELECT u.id, u.username, u.email, u.display_name, u.status, u.password_hash
             FROM identity_password_tokens t JOIN identity_users u ON u.id = t.user_id
             WHERE t.token_hash = $1 AND t.purpose = $2 AND t.consumed_at IS NULL
               AND t.expires_at > clock_timestamp() AND u.status = $3",
        )
        .bind(token.digest().as_slice())
        .bind(purpose.as_str())
        .bind(purpose.required_status())
        .fetch_optional(&self.pool)
        .await
        .map_err(database)?;
        let account = account.ok_or(ApplicationError::FailedPrecondition)?;
        let password = Password::new_secret(
            new_password,
            &[&account.username, &account.email, &account.display_name],
        )
        .map_err(|_| ApplicationError::InvalidInput)?;
        let hash = self.hasher.hash(password).await?;
        {
            let mut db_tx = crate::begin(&self.pool).await?;
            let result: Result<_, ApplicationError> = async {
                let tx = &mut db_tx;
                let consumed: Option<Uuid> = sqlx::query_scalar(
                    "UPDATE identity_password_tokens SET consumed_at = clock_timestamp()
                 WHERE token_hash = $1 AND purpose = $2 AND consumed_at IS NULL
                   AND expires_at > clock_timestamp()
                 RETURNING user_id",
                )
                .bind(token.digest().as_slice())
                .bind(purpose.as_str())
                .fetch_optional(tx.as_mut())
                .await
                .map_err(database)?;
                if consumed != Some(account.id) {
                    return Err(ApplicationError::FailedPrecondition);
                }
                let updated = sqlx::query(
                    "UPDATE identity_users
                 SET password_hash = $2, password_changed_at = clock_timestamp(),
                     status = 'active', version = version + 1, updated_at = clock_timestamp()
                 WHERE id = $1 AND status = $3",
                )
                .bind(account.id)
                .bind(&hash)
                .bind(purpose.required_status())
                .execute(tx.as_mut())
                .await
                .map_err(database)?;
                if updated.rows_affected() != 1 {
                    return Err(ApplicationError::FailedPrecondition);
                }
                consume_tokens(tx.as_mut(), account.id).await?;
                session::revoke_all(
                    tx.as_mut(),
                    user_id(account.id)?,
                    None,
                    RevocationReason::PasswordReset,
                )
                .await?;
                audit(
                    tx,
                    context,
                    None,
                    purpose.audit_action(),
                    "identity.user",
                    account.id,
                )
                .await
            }
            .await;
            crate::settle(db_tx, result).await
        }?;
        // The password is set; throttle cleanup failures are only logged.
        for key in [&account.username, &account.email] {
            throttle::clear_after_commit(&self.pool, Bucket::LoginAccount, key).await;
        }
        let user_key = user_key(Some(account.id), &account.username);
        throttle::clear_after_commit(&self.pool, Bucket::LoginUser, &user_key).await;
        Ok(())
    }
}

#[derive(Debug, Clone, Copy)]
enum TokenPurpose {
    Reset,
    Activation,
}

impl TokenPurpose {
    const fn as_str(self) -> &'static str {
        match self {
            Self::Reset => "reset",
            Self::Activation => "activation",
        }
    }

    const fn required_status(self) -> &'static str {
        match self {
            Self::Reset => "active",
            Self::Activation => "pending_activation",
        }
    }

    const fn audit_action(self) -> &'static str {
        match self {
            Self::Reset => "identity.password_reset.completed",
            Self::Activation => "identity.user.activated",
        }
    }
}

pub(crate) struct ChangePassword {
    expected_hash: String,
    new_hash: String,
    client: ClientInfo,
}

impl Command for ChangePassword {
    type Output = NewSession;
    const NAME: &'static str = "identity.password.change";

    fn validate(&self) -> Result<(), ApplicationError> {
        Ok(())
    }
}

impl<'t> CommandHandler<ChangePassword, Tx<'t>> for Handlers<'_> {
    async fn authorize(
        &self,
        _: &ChangePassword,
        context: &ExecutionContext,
        tx: &mut Tx<'t>,
    ) -> Result<(), ApplicationError> {
        verify_principal(tx.as_mut(), Principal::from_context(context)?, Lock::Shared).await
    }

    async fn handle(
        &self,
        command: ChangePassword,
        context: &ExecutionContext,
        tx: &mut Tx<'t>,
        _: &mut PendingEvents,
    ) -> Result<NewSession, ApplicationError> {
        let principal = Principal::from_context(context)?;
        let user = principal.user_id.as_uuid();
        let updated = sqlx::query(
            "UPDATE identity_users
             SET password_hash = $3, password_changed_at = clock_timestamp(),
                 version = version + 1, updated_at = clock_timestamp()
             WHERE id = $1 AND password_hash = $2 AND status = 'active'",
        )
        .bind(user)
        .bind(&command.expected_hash)
        .bind(&command.new_hash)
        .execute(tx.as_mut())
        .await
        .map_err(database)?;
        if updated.rows_affected() != 1 {
            return Err(ApplicationError::ConcurrencyConflict);
        }
        let kind: String = sqlx::query_scalar("SELECT kind FROM identity_sessions WHERE id = $1")
            .bind(principal.session_id.as_uuid())
            .fetch_one(tx.as_mut())
            .await
            .map_err(database)?;
        let kind = if kind == "native" {
            SessionKind::Native
        } else {
            SessionKind::Browser
        };
        consume_tokens(tx.as_mut(), user).await?;
        session::revoke_all(
            tx.as_mut(),
            principal.user_id,
            None,
            RevocationReason::PasswordChanged,
        )
        .await?;
        let session = session::create(
            tx.as_mut(),
            &self.identity.config.sessions,
            principal.user_id,
            kind,
            &command.client,
        )
        .await?;
        audit(
            tx,
            context,
            Some(user),
            "identity.password.changed",
            "identity.user",
            user,
        )
        .await?;
        Ok(session)
    }
}
