//! Signing in: throttling, credential verification and the new session.

use super::*;

impl Identity {
    /// Verifies credentials and creates a session. Every failure, whether the
    /// account is unknown, pending, disabled or the password wrong, returns the
    /// same `Unauthenticated` error after comparable Argon2 work.
    pub async fn login(
        &self,
        context: &ExecutionContext,
        input: LoginInput<'_>,
    ) -> Result<LoginOutcome, ApplicationError> {
        let parsed = LoginIdentifier::parse(input.identifier).ok();
        let account_key = account_key(input.identifier, parsed.as_ref());
        let source = source_key(input.client);
        let pair = format!("{account_key}\u{0}{source}");
        throttle::reserve(&self.pool, Bucket::LoginAccountSource, &pair).await?;
        throttle::reserve(&self.pool, Bucket::LoginAccount, &account_key).await?;
        throttle::reserve(&self.pool, Bucket::LoginSource, &source).await?;
        let account = match &parsed {
            Some(identifier) => {
                let mut connection = self.pool.acquire().await.map_err(database)?;
                find_account(&mut connection, identifier).await?
            }
            None => None,
        };
        let user_key = user_key(account.as_ref().map(|account| account.id), &account_key);
        throttle::reserve(&self.pool, Bucket::LoginUser, &user_key).await?;
        let verification = match Password::candidate(input.password) {
            Ok(password) => {
                self.hasher
                    .verify(
                        password,
                        account.as_ref().and_then(|a| a.password_hash.clone()),
                    )
                    .await?
            }
            Err(_) => Verification {
                valid: false,
                rehash: None,
            },
        };
        let accepted = account
            .as_ref()
            .filter(|account| verification.valid && account.status == "active");
        let Some(account) = accepted else {
            // Off the response path, so failures for existing accounts take no
            // longer than failures for unknown ones.
            if let Some(account) = &account {
                self.audit_detached(
                    *context,
                    "identity.login.failed",
                    "identity.user",
                    account.id,
                );
            }
            return Err(ApplicationError::Unauthenticated);
        };
        let user = user_id(account.id)?;
        let outcome = {
            let mut db_tx = crate::begin(&self.pool).await?;
            let result = self
                .establish_session(&mut db_tx, context, user, account, &verification, &input)
                .await;
            crate::settle(db_tx, result).await
        }?;
        // The login has committed; throttle cleanup failures are only logged.
        throttle::clear_after_commit(&self.pool, Bucket::LoginAccountSource, &pair).await;
        throttle::clear_after_commit(&self.pool, Bucket::LoginAccount, &account_key).await;
        throttle::clear_after_commit(&self.pool, Bucket::LoginUser, &user_key).await;
        // The source bucket counts failures only.
        throttle::release_after_commit(&self.pool, Bucket::LoginSource, &source).await;
        Ok(outcome)
    }

    /// The committed part of a login: confirms the verified password and
    /// status are still current, upgrades an outdated hash, replaces the
    /// previous session and creates the new one with its audit record.
    async fn establish_session(
        &self,
        tx: &mut Tx<'_>,
        context: &ExecutionContext,
        user: UserId,
        account: &Account,
        verification: &Verification,
        input: &LoginInput<'_>,
    ) -> Result<LoginOutcome, ApplicationError> {
        let current: Option<Option<String>> = sqlx::query_scalar(
            "SELECT password_hash FROM identity_users
         WHERE id = $1 AND status = 'active' FOR UPDATE",
        )
        .bind(account.id)
        .fetch_optional(tx.as_mut())
        .await
        .map_err(database)?;
        if current.flatten() != account.password_hash {
            // The password or status changed while it was being verified.
            return Err(ApplicationError::Unauthenticated);
        }
        if let Some(rehash) = &verification.rehash {
            sqlx::query("UPDATE identity_users SET password_hash = $2 WHERE id = $1")
                .bind(account.id)
                .bind(rehash)
                .execute(tx.as_mut())
                .await
                .map_err(database)?;
        }
        if let Some(previous) = input.replaces {
            sqlx::query(
                "UPDATE identity_sessions
             SET revoked_at = clock_timestamp(), revoked_reason = 'session_replaced'
             WHERE token_hash = $1 AND revoked_at IS NULL",
            )
            .bind(previous.digest().as_slice())
            .execute(tx.as_mut())
            .await
            .map_err(database)?;
        }
        let session = session::create(
            tx.as_mut(),
            &self.config.sessions,
            user,
            input.kind,
            input.client,
        )
        .await?;
        audit(
            tx,
            context,
            Some(account.id),
            "identity.login.succeeded",
            "identity.session",
            session.id.as_uuid(),
        )
        .await?;
        let user = views::load_user(tx.as_mut(), account.id)
            .await?
            .ok_or(ApplicationError::Internal)?;
        Ok(LoginOutcome { user, session })
    }
}
