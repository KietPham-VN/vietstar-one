//! Authentication flows: login, logout, password change, reset and activation.
//!
//! Login and token redemption run before a principal exists, so they are
//! explicit transactional operations rather than authorized commands. Slow
//! Argon2 work always happens outside database transactions; the transaction
//! then confirms the verified state is still current.

use crate::{
    Handlers, Identity, Tx, UserView, actor_id, audit,
    domain::{LoginIdentifier, UserId},
    mail::{LinkMail, LinkPurpose},
    password::{Password, Verification},
    policy::{Lock, Principal, database, verify_principal},
    secret::SecretToken,
    session::{self, ClientInfo, NewSession, RevocationReason, SessionKind},
    throttle::{self, Bucket},
    views,
};
use sqlx::PgConnection;
use std::time::Duration;
use uuid::Uuid;
use vietstar_application::{ApplicationError, Command, CommandHandler, PendingEvents};
use vietstar_shared_kernel::ExecutionContext;

pub struct LoginInput<'a> {
    pub identifier: &'a str,
    pub password: &'a str,
    pub kind: SessionKind,
    pub client: &'a ClientInfo,
    /// A session presented with the login request. It is revoked so a
    /// pre-set (fixated) session can never become authenticated.
    pub replaces: Option<&'a SecretToken>,
}

#[derive(Debug)]
pub struct LoginOutcome {
    pub user: UserView,
    pub session: NewSession,
}

#[derive(sqlx::FromRow)]
struct Account {
    id: Uuid,
    username: String,
    email: String,
    display_name: String,
    status: String,
    password_hash: Option<String>,
}

macro_rules! account_select {
    () => {
        "SELECT id, username, email, display_name, status, password_hash FROM identity_users"
    };
}

async fn find_account(
    connection: &mut PgConnection,
    identifier: &LoginIdentifier,
) -> Result<Option<Account>, ApplicationError> {
    let (sql, value) = match identifier {
        LoginIdentifier::Username(username) => (
            concat!(account_select!(), " WHERE username = $1"),
            username.as_str(),
        ),
        LoginIdentifier::Email(email) => (
            concat!(account_select!(), " WHERE email = $1"),
            email.as_str(),
        ),
    };
    sqlx::query_as(sql)
        .bind(value)
        .fetch_optional(connection)
        .await
        .map_err(database)
}

fn source_key(client: &ClientInfo) -> String {
    client
        .address
        .map_or_else(|| "unknown".to_owned(), |address| address.to_string())
}

/// Throttle key for an identifier even when it is malformed, so malformed
/// input cannot be used to bypass account throttling.
fn account_key(raw: &str, parsed: Option<&LoginIdentifier>) -> String {
    parsed.map_or_else(
        || raw.trim().to_lowercase().chars().take(254).collect(),
        |identifier| identifier.throttle_key().to_owned(),
    )
}

fn user_id(id: Uuid) -> Result<UserId, ApplicationError> {
    UserId::try_from(id).map_err(|_| ApplicationError::Internal)
}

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
            let result: Result<_, ApplicationError> = async {
                let tx = &mut db_tx;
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
            .await;
            crate::settle(db_tx, result).await
        }?;
        throttle::clear(&self.pool, Bucket::LoginAccountSource, &pair).await?;
        throttle::clear(&self.pool, Bucket::LoginAccount, &account_key).await?;
        // The source bucket counts failures only.
        throttle::release(&self.pool, Bucket::LoginSource, &source).await?;
        Ok(outcome)
    }

    /// Revokes the caller's current session.
    pub async fn logout(&self, context: &ExecutionContext) -> Result<(), ApplicationError> {
        self.execute(context, Logout { all: false })
            .await
            .map(|_| ())
    }

    /// Revokes every session of the caller, including the current one.
    pub async fn logout_all(&self, context: &ExecutionContext) -> Result<u64, ApplicationError> {
        self.execute(context, Logout { all: true }).await
    }

    /// Revokes one of the caller's own sessions.
    pub async fn revoke_own_session(
        &self,
        context: &ExecutionContext,
        session_id: &str,
    ) -> Result<(), ApplicationError> {
        let session_id = Uuid::try_parse(session_id).map_err(|_| ApplicationError::InvalidInput)?;
        self.execute(context, RevokeOwnSession { session_id }).await
    }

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
        throttle::reserve(&self.pool, Bucket::LoginAccount, &account.username).await?;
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
        throttle::clear(&self.pool, Bucket::LoginAccount, &account.username).await?;
        Ok(session)
    }

    /// Always succeeds for well-formed requests, whether or not the account
    /// exists. Active accounts receive a reset link and pending accounts a new
    /// activation link; disabled accounts receive nothing.
    pub async fn request_password_reset(
        &self,
        context: &ExecutionContext,
        identifier: &str,
        client: &ClientInfo,
    ) -> Result<(), ApplicationError> {
        let parsed = LoginIdentifier::parse(identifier).ok();
        let account_key = account_key(identifier, parsed.as_ref());
        let source = source_key(client);
        throttle::reserve(&self.pool, Bucket::ResetAccount, &account_key).await?;
        throttle::reserve(&self.pool, Bucket::ResetSource, &source).await?;
        let Some(identifier) = parsed else {
            return Ok(());
        };
        // The lookup, token issuance, audit and mail run after the response is
        // decided, so the response time does not reveal whether the account exists.
        let identity = self.clone();
        let context = *context;
        tokio::spawn(async move {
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
        for key in [&account.username, &account.email] {
            throttle::clear(&self.pool, Bucket::LoginAccount, key).await?;
        }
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

/// Replaces any outstanding token of the same purpose with a new one.
pub(crate) async fn issue_token(
    connection: &mut PgConnection,
    user: Uuid,
    purpose: &str,
    lifetime: Duration,
) -> Result<SecretToken, ApplicationError> {
    sqlx::query(
        "UPDATE identity_password_tokens SET consumed_at = clock_timestamp()
         WHERE user_id = $1 AND purpose = $2 AND consumed_at IS NULL",
    )
    .bind(user)
    .bind(purpose)
    .execute(&mut *connection)
    .await
    .map_err(database)?;
    let token = SecretToken::generate();
    sqlx::query(
        "INSERT INTO identity_password_tokens (id, user_id, purpose, token_hash, created_at, expires_at)
         VALUES ($1, $2, $3, $4, clock_timestamp(), clock_timestamp() + $5 * INTERVAL '1 millisecond')",
    )
    .bind(Uuid::now_v7())
    .bind(user)
    .bind(purpose)
    .bind(token.digest().as_slice())
    .bind(i64::try_from(lifetime.as_millis()).unwrap_or(i64::MAX))
    .execute(connection)
    .await
    .map_err(database)?;
    Ok(token)
}

/// Invalidates every outstanding reset and activation token of the user.
pub(crate) async fn consume_tokens(
    connection: &mut PgConnection,
    user: Uuid,
) -> Result<(), ApplicationError> {
    sqlx::query(
        "UPDATE identity_password_tokens SET consumed_at = clock_timestamp()
         WHERE user_id = $1 AND consumed_at IS NULL",
    )
    .bind(user)
    .execute(connection)
    .await
    .map_err(database)?;
    Ok(())
}

pub(crate) struct Logout {
    all: bool,
}

impl Command for Logout {
    type Output = u64;
    const NAME: &'static str = "identity.logout";

    fn validate(&self) -> Result<(), ApplicationError> {
        Ok(())
    }
}

impl<'t> CommandHandler<Logout, Tx<'t>> for Handlers<'_> {
    async fn authorize(
        &self,
        _: &Logout,
        context: &ExecutionContext,
        tx: &mut Tx<'t>,
    ) -> Result<(), ApplicationError> {
        verify_principal(tx.as_mut(), Principal::from_context(context)?, Lock::Shared).await
    }

    async fn handle(
        &self,
        command: Logout,
        context: &ExecutionContext,
        tx: &mut Tx<'t>,
        _: &mut PendingEvents,
    ) -> Result<u64, ApplicationError> {
        let principal = Principal::from_context(context)?;
        let revoked = if command.all {
            session::revoke_all(
                tx.as_mut(),
                principal.user_id,
                None,
                RevocationReason::LogoutAll,
            )
            .await?
        } else {
            u64::from(
                session::revoke_one(
                    tx.as_mut(),
                    principal.session_id,
                    principal.user_id,
                    RevocationReason::Logout,
                )
                .await?,
            )
        };
        let (action, resource_type, resource) = if command.all {
            (
                "identity.sessions.logged_out_all",
                "identity.user",
                principal.user_id.as_uuid(),
            )
        } else {
            (
                "identity.session.logged_out",
                "identity.session",
                principal.session_id.as_uuid(),
            )
        };
        audit(
            tx,
            context,
            actor_id(context),
            action,
            resource_type,
            resource,
        )
        .await?;
        Ok(revoked)
    }
}

pub(crate) struct RevokeOwnSession {
    session_id: Uuid,
}

impl Command for RevokeOwnSession {
    type Output = ();
    const NAME: &'static str = "identity.session.revoke_own";

    fn validate(&self) -> Result<(), ApplicationError> {
        Ok(())
    }
}

impl<'t> CommandHandler<RevokeOwnSession, Tx<'t>> for Handlers<'_> {
    async fn authorize(
        &self,
        _: &RevokeOwnSession,
        context: &ExecutionContext,
        tx: &mut Tx<'t>,
    ) -> Result<(), ApplicationError> {
        verify_principal(tx.as_mut(), Principal::from_context(context)?, Lock::Shared).await
    }

    async fn handle(
        &self,
        command: RevokeOwnSession,
        context: &ExecutionContext,
        tx: &mut Tx<'t>,
        _: &mut PendingEvents,
    ) -> Result<(), ApplicationError> {
        let principal = Principal::from_context(context)?;
        let session = vietstar_shared_kernel::SessionId::try_from(command.session_id)
            .map_err(|_| ApplicationError::NotFound)?;
        // Another user's session ID is indistinguishable from an unknown one.
        if !session::revoke_one(
            tx.as_mut(),
            session,
            principal.user_id,
            RevocationReason::RevokedByUser,
        )
        .await?
        {
            return Err(ApplicationError::NotFound);
        }
        audit(
            tx,
            context,
            actor_id(context),
            "identity.session.revoked",
            "identity.session",
            command.session_id,
        )
        .await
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
