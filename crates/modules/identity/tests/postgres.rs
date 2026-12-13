//! Identity and access management against PostgreSQL. Each test runs in its
//! own database created by the SQLx test harness from the real migrations.

use sqlx::{PgConnection, PgPool, QueryBuilder};
use std::{
    fmt::Debug,
    sync::{Arc, Mutex},
};
use uuid::Uuid;
use vietstar_application::ApplicationError;
use vietstar_identity::{
    BoxFuture, GlobalScopeOnly, Identity, IdentityConfig, LoginInput, LoginOutcome, NewUser,
    ScopeRegistry, UserFilter, UserStatus, UserView,
    domain::{Permission, Scope},
    mail::{LinkMail, LinkPurpose, MailSink},
    maintenance::{self, AdminAccount, BootstrapOutcome},
    password::{HashingConfig, PasswordHasher},
    policy,
    secret::SecretToken,
    session::{self, ClientInfo, SessionKind},
};
use vietstar_shared_kernel::{Actor, CorrelationId, ExecutionContext, PrincipalId, RequestId};

type TestResult = Result<(), Box<dyn std::error::Error + Send + Sync>>;

const ADMIN: &str = "root.admin";
const ADMIN_PASSWORD: &str = "correct horse battery staple";
const PASSWORD: &str = "a quiet harbour at dawn";
const NEW_PASSWORD: &str = "lanterns over the river";

#[derive(Default)]
struct Mailbox(Mutex<Vec<LinkMail>>);

impl MailSink for Mailbox {
    fn deliver(&self, mail: LinkMail) {
        self.0.lock().unwrap().push(mail);
    }
}

impl Mailbox {
    fn count(&self, address: &str) -> usize {
        self.0
            .lock()
            .unwrap()
            .iter()
            .filter(|mail| mail.to.as_str() == address)
            .count()
    }

    fn last(&self, address: &str, purpose: LinkPurpose) -> SecretToken {
        self.0
            .lock()
            .unwrap()
            .iter()
            .rev()
            .find(|mail| mail.to.as_str() == address && mail.purpose == purpose)
            .map(|mail| mail.token.clone())
            .expect("an email with a link")
    }

    /// Waits for mail sent after the response, as reset links are.
    async fn wait_for(&self, address: &str, count: usize) {
        for _ in 0..100 {
            if self.count(address) >= count {
                return;
            }
            tokio::time::sleep(std::time::Duration::from_millis(50)).await;
        }
        panic!("expected {count} emails to {address}");
    }

    async fn next(&self, address: &str, purpose: LinkPurpose, seen: usize) -> SecretToken {
        self.wait_for(address, seen + 1).await;
        self.last(address, purpose)
    }
}

/// Polls for effects written after the response, such as failure audits.
async fn eventually(mut check: impl AsyncFnMut() -> bool) -> bool {
    for _ in 0..100 {
        if check().await {
            return true;
        }
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    }
    false
}

/// Accepts the global scope and branches present in a fixture table, standing
/// in for the branch registry that arrives in a later phase.
struct FixtureBranches;

impl ScopeRegistry for FixtureBranches {
    fn contains<'a>(
        &'a self,
        connection: &'a mut PgConnection,
        scope: &'a Scope,
    ) -> BoxFuture<'a, Result<bool, ApplicationError>> {
        Box::pin(async move {
            match scope {
                Scope::Global => Ok(true),
                Scope::Branch(id) => {
                    sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM fixture_branch WHERE id = $1)")
                        .bind(id)
                        .fetch_one(connection)
                        .await
                        .map_err(|_| ApplicationError::Infrastructure)
                }
                _ => Ok(false),
            }
        })
    }
}

struct Harness {
    pool: PgPool,
    identity: Identity,
    mail: Arc<Mailbox>,
    admin: ExecutionContext,
    admin_id: Uuid,
}

fn anonymous() -> ExecutionContext {
    ExecutionContext::new(
        RequestId::generate(),
        CorrelationId::generate(),
        None,
        Actor::Anonymous,
    )
}

fn client() -> ClientInfo {
    ClientInfo {
        user_agent: "identity-tests".into(),
        address: Some("192.0.2.10".parse().unwrap()),
    }
}

fn hasher(iterations: u32) -> Arc<PasswordHasher> {
    Arc::new(
        PasswordHasher::new(HashingConfig {
            iterations,
            max_concurrent: 4,
            ..HashingConfig::default()
        })
        .unwrap(),
    )
}

fn failure<T: Debug>(result: Result<T, ApplicationError>) -> ApplicationError {
    result.expect_err("the operation must fail")
}

fn principal(outcome: &LoginOutcome) -> ExecutionContext {
    ExecutionContext::new(
        RequestId::generate(),
        CorrelationId::generate(),
        None,
        Actor::Principal(PrincipalId::try_from(outcome.user.id).unwrap()),
    )
    .with_session(outcome.session.id)
}

async fn login_outcome(
    identity: &Identity,
    who: &str,
    password: &str,
) -> Result<LoginOutcome, ApplicationError> {
    identity
        .login(
            &anonymous(),
            LoginInput {
                identifier: who,
                password,
                kind: SessionKind::Browser,
                client: &client(),
                replaces: None,
            },
        )
        .await
}

async fn login(
    identity: &Identity,
    who: &str,
    password: &str,
) -> Result<ExecutionContext, ApplicationError> {
    login_outcome(identity, who, password)
        .await
        .map(|outcome| principal(&outcome))
}

async fn harness_with(pool: PgPool, scopes: Arc<dyn ScopeRegistry>) -> Harness {
    let hasher = hasher(2);
    let created = maintenance::bootstrap_admin(
        &pool,
        &hasher,
        &anonymous(),
        AdminAccount {
            username: ADMIN,
            email: "root@example.vn",
            display_name: "Root Administrator",
        },
        ADMIN_PASSWORD,
    )
    .await
    .unwrap();
    let BootstrapOutcome::Created(admin_id) = created else {
        panic!("fresh database must bootstrap");
    };
    let mail = Arc::new(Mailbox::default());
    let identity = Identity::new(
        pool.clone(),
        hasher,
        IdentityConfig::default(),
        mail.clone(),
        scopes,
    )
    .unwrap();
    let admin = login(&identity, ADMIN, ADMIN_PASSWORD).await.unwrap();
    Harness {
        pool,
        identity,
        mail,
        admin,
        admin_id,
    }
}

async fn harness(pool: PgPool) -> Harness {
    harness_with(pool, Arc::new(GlobalScopeOnly)).await
}

impl Harness {
    async fn pending(&self, name: &str) -> UserView {
        self.pending_by(&self.admin, name).await
    }

    async fn pending_by(&self, creator: &ExecutionContext, name: &str) -> UserView {
        self.identity
            .create_user(
                creator,
                NewUser {
                    username: name,
                    email: &format!("{name}@example.vn"),
                    display_name: &format!("User {name}"),
                },
                None,
            )
            .await
            .unwrap()
    }

    /// Creates, activates through the emailed link and signs in a user.
    async fn user(&self, name: &str) -> (UserView, ExecutionContext) {
        self.user_by(&self.admin, name).await
    }

    /// Like `user`, created by `creator` (for tests where the root
    /// administrator may have lost its access).
    async fn user_by(
        &self,
        creator: &ExecutionContext,
        name: &str,
    ) -> (UserView, ExecutionContext) {
        let created = self.pending_by(creator, name).await;
        let token = self.mail.last(&created.email, LinkPurpose::Activation);
        self.identity
            .activate_account(&anonymous(), token.expose(), PASSWORD)
            .await
            .unwrap();
        let context = login(&self.identity, name, PASSWORD).await.unwrap();
        (created, context)
    }

    async fn role(&self, name: &str, permissions: &[Permission]) -> Uuid {
        let codes: Vec<String> = permissions.iter().map(|p| p.code().to_owned()).collect();
        self.identity
            .create_role(&self.admin, name, "", &codes, None)
            .await
            .unwrap()
            .id
    }

    async fn assign(&self, user: &UserView, role: Uuid) -> Uuid {
        self.identity
            .assign_role(
                &self.admin,
                &user.id.to_string(),
                &role.to_string(),
                Scope::Global,
                None,
            )
            .await
            .unwrap()
            .id
    }

    async fn grant(&self, user: &UserView, permission: Permission) -> Uuid {
        self.identity
            .grant_permission(
                &self.admin,
                &user.id.to_string(),
                permission.code(),
                Scope::Global,
                None,
            )
            .await
            .unwrap()
            .id
    }

    async fn list_users(
        &self,
        context: &ExecutionContext,
    ) -> Result<Vec<UserView>, ApplicationError> {
        self.identity
            .list_users(
                context,
                UserFilter {
                    page_size: 50,
                    page_token: "",
                    search: "",
                    status: "",
                },
            )
            .await
            .map(|page| page.items)
    }

    async fn audit_count(&self, action: &str) -> i64 {
        sqlx::query_scalar("SELECT count(*) FROM audit_records WHERE action = $1")
            .bind(action)
            .fetch_one(&self.pool)
            .await
            .unwrap()
    }
}

#[sqlx::test(migrations = "../../database/migrations")]
async fn bootstrap_is_idempotent_concurrency_safe_and_recoverable(pool: PgPool) -> TestResult {
    let hasher = hasher(2);
    let account = |name: &'static str| AdminAccount {
        username: name,
        email: "first@example.vn",
        display_name: "First Admin",
    };
    let context = anonymous();
    assert!(matches!(
        maintenance::bootstrap_admin(
            &pool,
            &hasher,
            &context,
            account("first.admin"),
            "password1234"
        )
        .await,
        Err(maintenance::BootstrapError::Password(_))
    ));
    let (left, right) = tokio::join!(
        maintenance::bootstrap_admin(
            &pool,
            &hasher,
            &context,
            account("first.admin"),
            ADMIN_PASSWORD
        ),
        maintenance::bootstrap_admin(
            &pool,
            &hasher,
            &context,
            account("first.admin"),
            ADMIN_PASSWORD
        ),
    );
    let created = [left?, right?]
        .iter()
        .filter(|outcome| matches!(outcome, BootstrapOutcome::Created(_)))
        .count();
    assert_eq!(
        created, 1,
        "concurrent bootstraps must create exactly one administrator"
    );
    assert_eq!(
        maintenance::bootstrap_admin(
            &pool,
            &hasher,
            &context,
            account("other.admin"),
            ADMIN_PASSWORD
        )
        .await?,
        BootstrapOutcome::AlreadyBootstrapped
    );
    assert_eq!(maintenance::active_administrators(&pool).await?, 1);
    let users: i64 = sqlx::query_scalar("SELECT count(*) FROM identity_users")
        .fetch_one(&pool)
        .await?;
    assert_eq!(users, 1);
    let audited: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM audit_records WHERE action = 'identity.admin.bootstrapped'",
    )
    .fetch_one(&pool)
    .await?;
    assert_eq!(audited, 1);

    // Break-glass recovery re-enables the account with a new password.
    sqlx::query("UPDATE identity_users SET status = 'disabled'")
        .execute(&pool)
        .await?;
    maintenance::recover_admin(&pool, &hasher, &context, "first.admin", NEW_PASSWORD).await?;
    let identity = Identity::new(
        pool.clone(),
        hasher,
        IdentityConfig::default(),
        Arc::new(Mailbox::default()),
        Arc::new(GlobalScopeOnly),
    )?;
    assert!(login(&identity, "first.admin", NEW_PASSWORD).await.is_ok());
    assert_eq!(
        failure(login(&identity, "first.admin", ADMIN_PASSWORD).await),
        ApplicationError::Unauthenticated
    );
    Ok(())
}

#[sqlx::test(migrations = "../../database/migrations")]
async fn catalog_sync_is_idempotent_and_unknown_codes_never_authorize(pool: PgPool) -> TestResult {
    let h = harness(pool).await;
    let again = maintenance::sync_permissions(&h.pool, &anonymous()).await?;
    assert_eq!((again.upserted, again.deprecated), (0, 0));
    let (carol, carol_context) = h.user("carol.nguyen").await;
    // A code that exists only in the database, e.g. left over from an old release.
    sqlx::query(
        "INSERT INTO identity_permissions (code, description, created_at)
         VALUES ('identity.users.everything', 'legacy', now())",
    )
    .execute(&h.pool)
    .await?;
    sqlx::query(
        "INSERT INTO identity_permission_grants (id, user_id, permission_code, scope_kind, granted_at)
         VALUES ($1, $2, 'identity.users.everything', 'global', now())",
    )
    .bind(Uuid::now_v7())
    .bind(carol.id)
    .execute(&h.pool)
    .await?;
    assert!(
        h.identity
            .current_user(&carol_context)
            .await?
            .grants
            .is_empty()
    );
    assert_eq!(
        failure(h.list_users(&carol_context).await),
        ApplicationError::PermissionDenied
    );
    let report = maintenance::sync_permissions(&h.pool, &anonymous()).await?;
    assert_eq!(report.deprecated, 1);

    // Deprecating a catalog code stops it authorizing at once.
    h.grant(&carol, Permission::UsersRead).await;
    let readers = h
        .role("Readers", &[Permission::UsersRead, Permission::RolesRead])
        .await;
    assert!(h.list_users(&carol_context).await.is_ok());
    sqlx::query(
        "UPDATE identity_permissions SET deprecated_at = now() WHERE code = 'identity.users.read'",
    )
    .execute(&h.pool)
    .await?;
    assert_eq!(
        failure(h.list_users(&carol_context).await),
        ApplicationError::PermissionDenied
    );
    // When the catalog defines it again it returns without its old holders:
    // direct grants are revoked (kept for history) and custom roles lose it.
    let report = maintenance::sync_permissions(&h.pool, &anonymous()).await?;
    assert_eq!(report.revived, 1);
    assert_eq!(
        failure(h.list_users(&carol_context).await),
        ApplicationError::PermissionDenied,
        "a returning code never silently restores old grants"
    );
    let revoked: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM identity_permission_grants
         WHERE user_id = $1 AND permission_code = 'identity.users.read' AND revoked_at IS NOT NULL",
    )
    .bind(carol.id)
    .fetch_one(&h.pool)
    .await?;
    assert_eq!(revoked, 1);
    let role = h.identity.get_role(&h.admin, &readers.to_string()).await?;
    assert_eq!(
        role.permission_codes,
        vec!["identity.roles.read".to_owned()]
    );
    assert_eq!(role.version, 2, "the role's version records the change");
    // Administrators hold it again, and it can be granted afresh.
    assert!(h.list_users(&h.admin).await.is_ok());
    h.grant(&carol, Permission::UsersRead).await;
    assert!(h.list_users(&carol_context).await.is_ok());
    assert_eq!(
        maintenance::sync_permissions(&h.pool, &anonymous())
            .await?
            .revived,
        0
    );

    // Client-supplied unknown codes are rejected, never stored.
    assert_eq!(
        failure(
            h.identity
                .create_role(&h.admin, "Wildcard", "", &["identity.*".to_owned()], None)
                .await
        ),
        ApplicationError::InvalidInput
    );
    Ok(())
}

#[sqlx::test(migrations = "../../database/migrations")]
async fn login_is_generic_throttled_and_never_locks_out_permanently(pool: PgPool) -> TestResult {
    let h = harness(pool).await;
    let (alice, _) = h.user("alice.tran").await;
    h.pending("pending.user").await;
    let (bob, _) = h.user("bob.le").await;
    let current = h.identity.get_user(&h.admin, &bob.id.to_string()).await?;
    h.identity
        .set_user_enabled(&h.admin, &bob.id.to_string(), current.version, false)
        .await?;
    for (who, password) in [
        ("nobody.here", PASSWORD),
        ("alice.tran", "wrong password entirely"),
        ("pending.user", PASSWORD),
        ("bob.le", PASSWORD),
        ("not a valid identifier!", PASSWORD),
        ("alice.tran", ""),
    ] {
        assert_eq!(
            failure(login(&h.identity, who, password).await),
            ApplicationError::Unauthenticated,
            "{who}"
        );
    }
    // Email is accepted as an identifier, case-insensitively.
    assert!(
        login(&h.identity, "ALICE.TRAN@example.vn", PASSWORD)
            .await
            .is_ok()
    );

    for _ in 0..5 {
        let _ = login(&h.identity, "alice.tran", "wrong password entirely").await;
    }
    assert_eq!(
        failure(login(&h.identity, "alice.tran", PASSWORD).await),
        ApplicationError::ResourceExhausted,
        "the correct password is refused while the account bucket is blocked"
    );
    // Blocks are temporary and never change account status.
    sqlx::query(
        "UPDATE identity_auth_throttle
         SET blocked_until = now() - interval '1 second', window_started_at = now() - interval '1 hour'",
    )
    .execute(&h.pool)
    .await?;
    assert!(login(&h.identity, "alice.tran", PASSWORD).await.is_ok());
    assert_eq!(
        h.identity
            .get_user(&h.admin, &alice.id.to_string())
            .await?
            .status,
        UserStatus::Active
    );

    assert!(eventually(async || h.audit_count("identity.login.failed").await >= 6).await);
    let leaked: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM identity_users
         WHERE password_hash IS NULL OR password_hash NOT LIKE '$argon2id$v=19$m=19456,t=2,p=1$%'",
    )
    .fetch_one(&h.pool)
    .await?;
    assert_eq!(
        leaked, 1,
        "only the never-activated account lacks an Argon2id hash"
    );
    Ok(())
}

#[sqlx::test(migrations = "../../database/migrations")]
async fn outdated_hash_parameters_are_upgraded_on_login(pool: PgPool) -> TestResult {
    let h = harness(pool).await;
    let stronger = Identity::new(
        h.pool.clone(),
        hasher(3),
        IdentityConfig::default(),
        h.mail.clone(),
        Arc::new(GlobalScopeOnly),
    )?;
    login(&stronger, ADMIN, ADMIN_PASSWORD).await?;
    let stored: String =
        sqlx::query_scalar("SELECT password_hash FROM identity_users WHERE username = $1")
            .bind(ADMIN)
            .fetch_one(&h.pool)
            .await?;
    assert!(
        stored.starts_with("$argon2id$v=19$m=19456,t=3,p=1$"),
        "{stored}"
    );
    assert!(login(&h.identity, ADMIN, ADMIN_PASSWORD).await.is_ok());
    Ok(())
}

#[sqlx::test(migrations = "../../database/migrations")]
async fn sessions_expire_rotate_and_revoke(pool: PgPool) -> TestResult {
    let h = harness(pool).await;
    let (alice, _) = h.user("alice.tran").await;
    let config = *h.identity.session_config();
    let first = login_outcome(&h.identity, "alice.tran", PASSWORD).await?;
    let second = login_outcome(&h.identity, "alice.tran", PASSWORD).await?;
    let authenticate = |token: SecretToken, kind| {
        let pool = h.pool.clone();
        async move { session::authenticate(&pool, &config, &token, kind).await }
    };
    assert!(
        authenticate(first.session.token.clone(), SessionKind::Browser)
            .await?
            .is_some()
    );
    assert!(
        authenticate(first.session.token.clone(), SessionKind::Native)
            .await?
            .is_none(),
        "a browser session is not a bearer token"
    );
    let stored: Vec<u8> =
        sqlx::query_scalar("SELECT token_hash FROM identity_sessions WHERE id = $1")
            .bind(first.session.id.as_uuid())
            .fetch_one(&h.pool)
            .await?;
    assert_eq!(stored, first.session.token.digest().to_vec());
    assert_ne!(stored, first.session.token.expose().as_bytes());

    // Idle and absolute expiry.
    sqlx::query(
        "UPDATE identity_sessions SET idle_expires_at = created_at + interval '1 millisecond' WHERE id = $1",
    )
    .bind(first.session.id.as_uuid())
    .execute(&h.pool)
    .await?;
    assert!(
        authenticate(first.session.token.clone(), SessionKind::Browser)
            .await?
            .is_none()
    );
    let third = login_outcome(&h.identity, "alice.tran", PASSWORD).await?;
    sqlx::query(
        "UPDATE identity_sessions
         SET absolute_expires_at = created_at + interval '1 millisecond',
             idle_expires_at = created_at + interval '1 millisecond'
         WHERE id = $1",
    )
    .bind(third.session.id.as_uuid())
    .execute(&h.pool)
    .await?;
    assert!(
        authenticate(third.session.token.clone(), SessionKind::Browser)
            .await?
            .is_none()
    );

    // Users revoke their own sessions only.
    let alice_context = principal(&second);
    let other = login_outcome(&h.identity, "alice.tran", PASSWORD).await?;
    h.identity
        .revoke_own_session(&alice_context, &other.session.id.to_string())
        .await?;
    assert!(
        authenticate(other.session.token.clone(), SessionKind::Browser)
            .await?
            .is_none()
    );
    let admin_session = h.admin.session_id.unwrap().to_string();
    assert_eq!(
        failure(
            h.identity
                .revoke_own_session(&alice_context, &admin_session)
                .await
        ),
        ApplicationError::NotFound
    );

    // Changing the password ends every session and returns a fresh one.
    let parallel = login_outcome(&h.identity, "alice.tran", PASSWORD).await?;
    assert_eq!(
        failure(
            h.identity
                .change_password(&alice_context, "not my password", NEW_PASSWORD, &client())
                .await
        ),
        ApplicationError::PermissionDenied
    );
    let rotated = h
        .identity
        .change_password(&alice_context, PASSWORD, NEW_PASSWORD, &client())
        .await?;
    assert!(
        authenticate(second.session.token.clone(), SessionKind::Browser)
            .await?
            .is_none()
    );
    assert!(
        authenticate(parallel.session.token.clone(), SessionKind::Browser)
            .await?
            .is_none()
    );
    assert!(
        authenticate(rotated.token.clone(), SessionKind::Browser)
            .await?
            .is_some()
    );
    assert_eq!(
        failure(h.identity.current_user(&alice_context).await),
        ApplicationError::Unauthenticated
    );

    // Disabling an account revokes its sessions in the same transaction.
    let current = h.identity.get_user(&h.admin, &alice.id.to_string()).await?;
    h.identity
        .set_user_enabled(&h.admin, &alice.id.to_string(), current.version, false)
        .await?;
    assert!(
        authenticate(rotated.token.clone(), SessionKind::Browser)
            .await?
            .is_none()
    );
    let reasons: Vec<String> = sqlx::query_scalar(
        "SELECT DISTINCT revoked_reason FROM identity_sessions
         WHERE user_id = $1 AND revoked_reason IS NOT NULL ORDER BY 1",
    )
    .bind(alice.id)
    .fetch_all(&h.pool)
    .await?;
    assert_eq!(
        reasons,
        ["account_disabled", "password_changed", "revoked_by_user"]
    );

    // Logging out everywhere.
    let admin_two = login_outcome(&h.identity, ADMIN, ADMIN_PASSWORD).await?;
    let revoked = h.identity.logout_all(&h.admin).await?;
    assert!(revoked >= 2);
    assert!(
        authenticate(admin_two.session.token.clone(), SessionKind::Browser)
            .await?
            .is_none()
    );
    Ok(())
}

#[sqlx::test(migrations = "../../database/migrations")]
async fn password_reset_links_are_single_use_expire_and_revoke_sessions(
    pool: PgPool,
) -> TestResult {
    let h = harness(pool).await;
    let (alice, alice_context) = h.user("alice.tran").await;
    let address = alice.email.clone();
    h.identity
        .request_password_reset(&anonymous(), "nobody.here", &client())
        .await?;
    let seen = h.mail.count(&address);
    h.identity
        .request_password_reset(&anonymous(), &address, &client())
        .await?;
    let token = h
        .mail
        .next(&address, LinkPurpose::PasswordReset, seen)
        .await;
    let stored: i64 =
        sqlx::query_scalar("SELECT count(*) FROM identity_password_tokens WHERE token_hash = $1")
            .bind(token.digest().as_slice())
            .fetch_one(&h.pool)
            .await?;
    assert_eq!(stored, 1, "only the digest is stored");

    // A policy failure leaves the link usable.
    assert_eq!(
        failure(
            h.identity
                .complete_password_reset(&anonymous(), token.expose(), "short")
                .await
        ),
        ApplicationError::InvalidInput
    );
    let (first_caller, second_caller) = (anonymous(), anonymous());
    let (left, right) = tokio::join!(
        h.identity
            .complete_password_reset(&first_caller, token.expose(), NEW_PASSWORD),
        h.identity
            .complete_password_reset(&second_caller, token.expose(), NEW_PASSWORD),
    );
    assert_eq!(
        [left.is_ok(), right.is_ok()]
            .iter()
            .filter(|ok| **ok)
            .count(),
        1,
        "concurrent redemptions consume the link once"
    );
    assert_eq!(
        failure(
            h.identity
                .complete_password_reset(&anonymous(), token.expose(), NEW_PASSWORD)
                .await
        ),
        ApplicationError::FailedPrecondition
    );
    assert_eq!(
        failure(h.identity.current_user(&alice_context).await),
        ApplicationError::Unauthenticated,
        "a reset signs the account out everywhere"
    );
    assert!(login(&h.identity, "alice.tran", NEW_PASSWORD).await.is_ok());
    assert_eq!(
        failure(
            h.identity
                .activate_account(&anonymous(), token.expose(), NEW_PASSWORD)
                .await
        ),
        ApplicationError::FailedPrecondition,
        "a reset link is not an activation link"
    );

    // Expired links fail like used ones.
    let seen = h.mail.count(&address);
    h.identity
        .request_password_reset(&anonymous(), "alice.tran", &client())
        .await?;
    let expired = h
        .mail
        .next(&address, LinkPurpose::PasswordReset, seen)
        .await;
    sqlx::query(
        "UPDATE identity_password_tokens SET expires_at = created_at + interval '1 millisecond'
         WHERE token_hash = $1",
    )
    .bind(expired.digest().as_slice())
    .execute(&h.pool)
    .await?;
    assert_eq!(
        failure(
            h.identity
                .complete_password_reset(&anonymous(), expired.expose(), PASSWORD)
                .await
        ),
        ApplicationError::FailedPrecondition
    );
    assert_eq!(
        failure(
            h.identity
                .complete_password_reset(&anonymous(), "malformed", PASSWORD)
                .await
        ),
        ApplicationError::FailedPrecondition
    );

    // Requests are throttled per identifier and source (three an hour); the
    // response never reveals whether the account exists.
    let seen = h.mail.count(&address);
    for _ in 0..2 {
        h.identity
            .request_password_reset(&anonymous(), &address, &client())
            .await?;
    }
    h.mail.wait_for(&address, seen + 2).await;
    let before = h.mail.count(&address);
    assert_eq!(
        failure(
            h.identity
                .request_password_reset(&anonymous(), &address, &client())
                .await
        ),
        ApplicationError::ResourceExhausted
    );
    // Every reset task has finished, so no mail can still arrive (D14).
    h.identity.background_idle().await;
    assert_eq!(h.mail.count(&address), before);
    assert!(h.audit_count("identity.password_reset.completed").await == 1);
    Ok(())
}

#[sqlx::test(migrations = "../../database/migrations")]
async fn concurrent_guesses_cannot_overrun_the_throttle(pool: PgPool) -> TestResult {
    let h = harness(pool).await;
    h.user("kim.dang").await;
    let attempts = (0..12).map(|_| login(&h.identity, "kim.dang", "wrong password entirely"));
    let results = futures_join_all(attempts).await;
    let verified = results
        .iter()
        .filter(|result| matches!(result, Err(ApplicationError::Unauthenticated)))
        .count();
    assert_eq!(
        verified, 5,
        "a burst gets exactly the window's attempts: {results:?}"
    );
    assert_eq!(
        failure(login(&h.identity, "kim.dang", PASSWORD).await),
        ApplicationError::ResourceExhausted
    );

    // Another source still gets its own attempts at the account; the account
    // as a whole is blocked only at a much higher rate.
    let elsewhere = ClientInfo {
        user_agent: "identity-tests".into(),
        address: Some("198.51.100.7".parse().unwrap()),
    };
    let outcome = h
        .identity
        .login(
            &anonymous(),
            LoginInput {
                identifier: "kim.dang",
                password: PASSWORD,
                kind: SessionKind::Browser,
                client: &elsewhere,
                replaces: None,
            },
        )
        .await;
    assert!(outcome.is_ok());
    Ok(())
}

async fn futures_join_all<F: std::future::Future>(
    futures: impl Iterator<Item = F>,
) -> Vec<F::Output> {
    let handles: Vec<_> = futures.collect();
    let mut outputs = Vec::with_capacity(handles.len());
    // Polls every attempt concurrently on this task.
    let mut pinned: Vec<_> = handles.into_iter().map(Box::pin).collect();
    let mut done: Vec<Option<F::Output>> = (0..pinned.len()).map(|_| None).collect();
    std::future::poll_fn(|cx| {
        let mut pending = false;
        for (future, slot) in pinned.iter_mut().zip(done.iter_mut()) {
            if slot.is_none() {
                match future.as_mut().poll(cx) {
                    std::task::Poll::Ready(output) => *slot = Some(output),
                    std::task::Poll::Pending => pending = true,
                }
            }
        }
        if pending {
            std::task::Poll::Pending
        } else {
            std::task::Poll::Ready(())
        }
    })
    .await;
    outputs.extend(done.into_iter().map(Option::unwrap));
    outputs
}

#[sqlx::test(migrations = "../../database/migrations")]
async fn temporary_authority_cannot_be_made_permanent_or_self_conferred(
    pool: PgPool,
) -> TestResult {
    let h = harness(pool).await;
    let (lena, lena_context) = h.user("lena.ha").await;
    let (mai, _) = h.user("mai.lam").await;
    let in_a_day = chrono::Utc::now() + chrono::Duration::days(1);
    for permission in [
        Permission::PermissionsGrant,
        Permission::UsersRead,
        Permission::RolesCreate,
    ] {
        h.identity
            .grant_permission(
                &h.admin,
                &lena.id.to_string(),
                permission.code(),
                Scope::Global,
                Some(in_a_day),
            )
            .await?;
    }
    let mai_id = mai.id.to_string();
    let grant = |expires| {
        h.identity.grant_permission(
            &lena_context,
            &mai_id,
            Permission::UsersRead.code(),
            Scope::Global,
            expires,
        )
    };
    assert_eq!(
        failure(grant(None).await),
        ApplicationError::PermissionDenied
    );
    assert_eq!(
        failure(grant(Some(in_a_day + chrono::Duration::hours(1))).await),
        ApplicationError::PermissionDenied
    );
    assert!(
        grant(Some(in_a_day - chrono::Duration::hours(1)))
            .await
            .is_ok()
    );
    // Roles never expire, so temporary holders cannot build one.
    assert_eq!(
        failure(
            h.identity
                .create_role(
                    &lena_context,
                    "Keepers",
                    "",
                    &[Permission::UsersRead.code().into()],
                    None
                )
                .await
        ),
        ApplicationError::PermissionDenied
    );
    // Nobody confers access on themselves, administrators included.
    assert_eq!(
        failure(
            h.identity
                .grant_permission(
                    &h.admin,
                    &h.admin_id.to_string(),
                    Permission::AuditRead.code(),
                    Scope::Global,
                    None
                )
                .await
        ),
        ApplicationError::PermissionDenied
    );
    // A temporary holder does not dominate a permanent one.
    let (nam, _) = h.user("nam.ta").await;
    h.grant(&nam, Permission::UsersRead).await;
    h.identity
        .grant_permission(
            &h.admin,
            &lena.id.to_string(),
            Permission::UsersUpdate.code(),
            Scope::Global,
            None,
        )
        .await?;
    let nam_view = h.identity.get_user(&h.admin, &nam.id.to_string()).await?;
    assert_eq!(
        failure(
            h.identity
                .update_user(
                    &lena_context,
                    &nam.id.to_string(),
                    nam_view.version,
                    "nam.ta@example.vn",
                    "Nam"
                )
                .await
        ),
        ApplicationError::PermissionDenied
    );

    // Access that lapsed can be conferred again.
    sqlx::query(
        "UPDATE identity_permission_grants SET expires_at = granted_at + interval '1 millisecond'
         WHERE user_id = $1",
    )
    .bind(mai.id)
    .execute(&h.pool)
    .await?;
    assert!(h.grant(&mai, Permission::UsersRead).await != Uuid::nil());
    Ok(())
}

#[sqlx::test(migrations = "../../database/migrations")]
async fn authorization_defaults_to_deny_and_unions_live_grants(pool: PgPool) -> TestResult {
    let h = harness(pool).await;
    let (carol, carol_context) = h.user("carol.nguyen").await;
    assert_eq!(
        failure(h.list_users(&carol_context).await),
        ApplicationError::PermissionDenied
    );
    assert_eq!(
        failure(h.identity.list_roles(&carol_context).await),
        ApplicationError::PermissionDenied
    );
    assert!(
        h.identity
            .effective_permissions(&carol_context, &carol.id.to_string())
            .await?
            .is_empty(),
        "anyone may read their own permissions"
    );
    assert_eq!(
        failure(
            h.identity
                .effective_permissions(&carol_context, &h.admin_id.to_string())
                .await
        ),
        ApplicationError::PermissionDenied
    );

    let readers = h.role("User readers", &[Permission::UsersRead]).await;
    let role_readers = h.role("Role readers", &[Permission::RolesRead]).await;
    let first = h.assign(&carol, readers).await;
    h.assign(&carol, role_readers).await;
    assert!(h.list_users(&carol_context).await.is_ok());
    assert!(h.identity.list_roles(&carol_context).await.is_ok());
    let codes: Vec<_> = h
        .identity
        .current_user(&carol_context)
        .await?
        .grants
        .into_iter()
        .map(|grant| grant.permission)
        .collect();
    assert_eq!(codes, [Permission::RolesRead, Permission::UsersRead]);

    let direct = h.grant(&carol, Permission::AuditRead).await;
    assert!(
        h.identity
            .list_audit_records(&carol_context, 10, "", "")
            .await
            .is_ok()
    );
    h.identity
        .revoke_permission(&h.admin, &direct.to_string())
        .await?;
    assert_eq!(
        failure(
            h.identity
                .list_audit_records(&carol_context, 10, "", "")
                .await
        ),
        ApplicationError::PermissionDenied,
        "revocation applies to the next request"
    );
    h.identity
        .remove_role_assignment(&h.admin, &first.to_string())
        .await?;
    assert_eq!(
        failure(h.list_users(&carol_context).await),
        ApplicationError::PermissionDenied
    );

    // Expired grants stop authorizing.
    h.identity
        .grant_permission(
            &h.admin,
            &carol.id.to_string(),
            Permission::UsersRead.code(),
            Scope::Global,
            Some(chrono::Utc::now() + chrono::Duration::hours(1)),
        )
        .await?;
    assert!(h.list_users(&carol_context).await.is_ok());
    sqlx::query(
        "UPDATE identity_permission_grants SET expires_at = granted_at + interval '1 millisecond'
         WHERE user_id = $1",
    )
    .bind(carol.id)
    .execute(&h.pool)
    .await?;
    assert_eq!(
        failure(h.list_users(&carol_context).await),
        ApplicationError::PermissionDenied
    );
    assert_eq!(
        failure(
            h.identity
                .grant_permission(
                    &h.admin,
                    &carol.id.to_string(),
                    Permission::UsersRead.code(),
                    Scope::Global,
                    Some(chrono::Utc::now() - chrono::Duration::hours(1)),
                )
                .await
        ),
        ApplicationError::InvalidInput
    );
    Ok(())
}

#[sqlx::test(migrations = "../../database/migrations")]
async fn delegation_never_exceeds_the_actors_own_authority(pool: PgPool) -> TestResult {
    let h = harness(pool).await;
    let (dave, dave_context) = h.user("dave.pham").await;
    let (erin, _) = h.user("erin.vo").await;
    let delegator = h
        .role(
            "Delegator",
            &[
                Permission::UsersRead,
                Permission::UsersDisable,
                Permission::RolesRead,
                Permission::RolesAssign,
                Permission::RolesCreate,
                Permission::PermissionsGrant,
            ],
        )
        .await;
    h.assign(&dave, delegator).await;
    let readers = h.role("Readers", &[Permission::UsersRead]).await;
    let auditors = h.role("Auditors", &[Permission::AuditRead]).await;
    let roles = h.identity.list_roles(&h.admin).await?;
    let administrator = roles.iter().find(|role| role.system).unwrap().id;

    let erin_id = erin.id.to_string();
    let assign = |role: Uuid| {
        let (identity, context, erin_id) = (&h.identity, &dave_context, &erin_id);
        async move {
            identity
                .assign_role(context, erin_id, &role.to_string(), Scope::Global, None)
                .await
        }
    };
    assert!(assign(readers).await.is_ok());
    assert_eq!(
        failure(assign(auditors).await),
        ApplicationError::PermissionDenied
    );
    assert_eq!(
        failure(assign(administrator).await),
        ApplicationError::PermissionDenied
    );
    assert_eq!(
        failure(
            h.identity
                .create_role(
                    &dave_context,
                    "Escalate",
                    "",
                    &[Permission::AuditRead.code().into()],
                    None
                )
                .await
        ),
        ApplicationError::PermissionDenied
    );
    assert!(
        h.identity
            .create_role(
                &dave_context,
                "Subset",
                "",
                &[Permission::UsersRead.code().into()],
                None
            )
            .await
            .is_ok()
    );
    let grant = |permission: Permission| {
        h.identity.grant_permission(
            &dave_context,
            &erin_id,
            permission.code(),
            Scope::Global,
            None,
        )
    };
    assert_eq!(
        failure(grant(Permission::SessionsRevoke).await),
        ApplicationError::PermissionDenied
    );
    assert!(grant(Permission::UsersDisable).await.is_ok());

    // Dave may administer Erin, whose access is a subset of his, but not the administrator.
    let admin_view = h
        .identity
        .get_user(&h.admin, &h.admin_id.to_string())
        .await?;
    assert_eq!(
        failure(
            h.identity
                .set_user_enabled(
                    &dave_context,
                    &h.admin_id.to_string(),
                    admin_view.version,
                    false
                )
                .await
        ),
        ApplicationError::PermissionDenied
    );
    let erin_view = h.identity.get_user(&h.admin, &erin.id.to_string()).await?;
    assert!(
        h.identity
            .set_user_enabled(
                &dave_context,
                &erin.id.to_string(),
                erin_view.version,
                false
            )
            .await
            .is_ok()
    );

    // The system role cannot be edited or deleted, even by an administrator.
    let system = h
        .identity
        .get_role(&h.admin, &administrator.to_string())
        .await?;
    assert_eq!(
        failure(
            h.identity
                .update_role(
                    &h.admin,
                    &administrator.to_string(),
                    system.version,
                    "Renamed",
                    "",
                    &[]
                )
                .await
        ),
        ApplicationError::FailedPrecondition
    );
    assert_eq!(
        failure(
            h.identity
                .delete_role(&h.admin, &administrator.to_string(), system.version)
                .await
        ),
        ApplicationError::FailedPrecondition
    );
    // System assignments are global and permanent.
    assert_eq!(
        failure(
            h.identity
                .assign_role(
                    &h.admin,
                    &dave.id.to_string(),
                    &administrator.to_string(),
                    Scope::Global,
                    Some(chrono::Utc::now() + chrono::Duration::days(1)),
                )
                .await
        ),
        ApplicationError::InvalidInput
    );
    Ok(())
}

#[sqlx::test(migrations = "../../database/migrations")]
async fn the_last_administrator_survives_concurrent_removal(pool: PgPool) -> TestResult {
    let h = harness(pool).await;
    let administrator = h
        .identity
        .list_roles(&h.admin)
        .await?
        .into_iter()
        .find(|role| role.system)
        .unwrap()
        .id;
    let own = h
        .identity
        .list_role_assignments(&h.admin, &h.admin_id.to_string())
        .await?;
    assert_eq!(
        failure(
            h.identity
                .remove_role_assignment(&h.admin, &own[0].id.to_string())
                .await
        ),
        ApplicationError::FailedPrecondition
    );
    let admin_view = h
        .identity
        .get_user(&h.admin, &h.admin_id.to_string())
        .await?;
    assert_eq!(
        failure(
            h.identity
                .set_user_enabled(&h.admin, &h.admin_id.to_string(), admin_view.version, false)
                .await
        ),
        ApplicationError::FailedPrecondition
    );

    // Two administrators remove each other at the same time: one must remain.
    let (frank, frank_context) = h.user("frank.do").await;
    let frank_assignment = h.assign(&frank, administrator).await;
    let (frank_assignment, root_assignment) = (frank_assignment.to_string(), own[0].id.to_string());
    let (left, right) = tokio::join!(
        h.identity
            .remove_role_assignment(&h.admin, &frank_assignment),
        h.identity
            .remove_role_assignment(&frank_context, &root_assignment),
    );
    assert!(left.is_err() || right.is_err());
    assert_eq!(maintenance::active_administrators(&h.pool).await?, 1);

    // And disabling each other concurrently.
    let survivor = if left.is_err() {
        &frank_context
    } else {
        &h.admin
    };
    // Either administrator may win the race above, so the survivor creates the
    // next one: the root administrator may no longer hold any permission.
    let (gina, gina_context) = h.user_by(survivor, "gina.ho").await;
    h.identity
        .assign_role(
            survivor,
            &gina.id.to_string(),
            &administrator.to_string(),
            Scope::Global,
            None,
        )
        .await?;
    let survivor_id = match survivor.actor {
        Actor::Principal(id) => id.as_uuid(),
        _ => unreachable!(),
    };
    let survivor_view = h
        .identity
        .get_user(survivor, &survivor_id.to_string())
        .await?;
    let gina_view = h.identity.get_user(survivor, &gina.id.to_string()).await?;
    let (gina_id, survivor_id) = (gina.id.to_string(), survivor_id.to_string());
    let (left, right) = tokio::join!(
        h.identity
            .set_user_enabled(survivor, &gina_id, gina_view.version, false),
        h.identity
            .set_user_enabled(&gina_context, &survivor_id, survivor_view.version, false),
    );
    assert!(left.is_err() || right.is_err());
    assert_eq!(maintenance::active_administrators(&h.pool).await?, 1);
    Ok(())
}

#[sqlx::test(migrations = "../../database/migrations")]
async fn idempotent_replay_revalidates_authorization(pool: PgPool) -> TestResult {
    let h = harness(pool).await;
    let (grace, grace_context) = h.user("grace.bui").await;
    let creators = h.role("Creators", &[Permission::UsersCreate]).await;
    let assignment = h.assign(&grace, creators).await;
    let input = || NewUser {
        username: "henry.ly",
        email: "henry.ly@example.vn",
        display_name: "Henry",
    };
    let first = h
        .identity
        .create_user(&grace_context, input(), Some("create-henry-1"))
        .await?;
    let replay = h
        .identity
        .create_user(&grace_context, input(), Some("create-henry-1"))
        .await?;
    assert_eq!(first, replay);
    assert_eq!(
        h.mail.count("henry.ly@example.vn"),
        1,
        "a replay sends no second email"
    );
    assert_eq!(
        failure(
            h.identity
                .create_user(
                    &grace_context,
                    NewUser {
                        username: "henry.ly2",
                        ..input()
                    },
                    Some("create-henry-1")
                )
                .await
        ),
        ApplicationError::Conflict
    );
    h.identity
        .remove_role_assignment(&h.admin, &assignment.to_string())
        .await?;
    assert_eq!(
        failure(
            h.identity
                .create_user(&grace_context, input(), Some("create-henry-1"))
                .await
        ),
        ApplicationError::PermissionDenied,
        "a stored result is not returned to a caller who lost the permission"
    );
    // Without a key, a duplicate is a conflict rather than a second account.
    assert_eq!(
        failure(h.identity.create_user(&h.admin, input(), None).await),
        ApplicationError::Conflict
    );
    Ok(())
}

/// Makes every idempotency receipt write fail, so a command fails after its
/// business writes, audit records and queued mail, just before commit.
async fn fail_receipt_writes(pool: &PgPool, enabled: bool) {
    let statements: &[&'static str] = if enabled {
        &[
            "CREATE FUNCTION test_fail_receipt() RETURNS trigger LANGUAGE plpgsql AS
             $$ BEGIN RAISE EXCEPTION 'injected receipt failure'; END $$",
            "CREATE TRIGGER test_fail_receipt BEFORE INSERT ON command_idempotency
             FOR EACH ROW EXECUTE FUNCTION test_fail_receipt()",
        ]
    } else {
        &["DROP TRIGGER test_fail_receipt ON command_idempotency"]
    };
    for statement in statements {
        sqlx::query(*statement).execute(pool).await.unwrap();
    }
}

/// Pins the command pipeline before modules share it (Phase 05.4 B1): mail
/// queued by a command leaves only after commit, a command that fails just
/// before commit leaves no user, audit record or receipt, a replay writes
/// nothing again, and idempotency keys need a signed-in principal.
#[sqlx::test(migrations = "../../database/migrations")]
async fn the_command_pipeline_sends_mail_only_after_commit(pool: PgPool) -> TestResult {
    let h = harness(pool).await;
    let input = || NewUser {
        username: "ivy.ha",
        email: "ivy.ha@example.vn",
        display_name: "Ivy",
    };
    let created_audits = || async {
        sqlx::query_scalar::<_, i64>(
            "SELECT count(*) FROM audit_records WHERE action = 'identity.user.created'",
        )
        .fetch_one(&h.pool)
        .await
        .unwrap()
    };
    let audits_before = created_audits().await;
    fail_receipt_writes(&h.pool, true).await;
    assert_eq!(
        failure(
            h.identity
                .create_user(&h.admin, input(), Some("create-ivy"))
                .await
        ),
        ApplicationError::Infrastructure
    );
    fail_receipt_writes(&h.pool, false).await;
    assert_eq!(
        h.mail.count("ivy.ha@example.vn"),
        0,
        "no mail for a rolled-back command"
    );
    let users: i64 =
        sqlx::query_scalar("SELECT count(*) FROM identity_users WHERE username = 'ivy.ha'")
            .fetch_one(&h.pool)
            .await?;
    assert_eq!(users, 0, "the user write is rolled back");
    assert_eq!(
        created_audits().await,
        audits_before,
        "the audit record is rolled back"
    );

    let created = h
        .identity
        .create_user(&h.admin, input(), Some("create-ivy"))
        .await?;
    let replay = h
        .identity
        .create_user(&h.admin, input(), Some("create-ivy"))
        .await?;
    assert_eq!(created, replay);
    assert_eq!(h.mail.count("ivy.ha@example.vn"), 1);
    assert_eq!(
        created_audits().await,
        audits_before + 1,
        "a replay is not audited again"
    );
    assert_eq!(
        failure(
            h.identity
                .create_user(&anonymous(), input(), Some("create-ivy"))
                .await
        ),
        ApplicationError::Unauthenticated
    );
    Ok(())
}

#[sqlx::test(migrations = "../../database/migrations")]
async fn scoped_grants_filter_rows_and_counts_in_sql(pool: PgPool) -> TestResult {
    sqlx::raw_sql(
        "CREATE TABLE fixture_branch (id uuid PRIMARY KEY);
         CREATE TABLE fixture_record (
            id uuid PRIMARY KEY, branch_id uuid, warehouse_id uuid, name text NOT NULL
         );",
    )
    .execute(&pool)
    .await?;
    let (branch_a, branch_b) = (Uuid::now_v7(), Uuid::now_v7());
    for branch in [branch_a, branch_b] {
        sqlx::query("INSERT INTO fixture_branch (id) VALUES ($1)")
            .bind(branch)
            .execute(&pool)
            .await?;
    }
    for (name, branch) in [
        ("a1", branch_a),
        ("a2", branch_a),
        ("a3", branch_a),
        ("b1", branch_b),
    ] {
        sqlx::query("INSERT INTO fixture_record (id, branch_id, name) VALUES ($1, $2, $3)")
            .bind(Uuid::now_v7())
            .bind(branch)
            .bind(name)
            .execute(&pool)
            .await?;
    }
    let h = harness_with(pool, Arc::new(FixtureBranches)).await;
    let (ivan, ivan_context) = h.user("ivan.mai").await;
    let (_, jade_context) = h.user("jade.cao").await;
    h.identity
        .grant_permission(
            &h.admin,
            &ivan.id.to_string(),
            Permission::UsersRead.code(),
            Scope::Branch(branch_a),
            None,
        )
        .await?;
    assert_eq!(
        failure(
            h.identity
                .grant_permission(
                    &h.admin,
                    &ivan.id.to_string(),
                    Permission::UsersRead.code(),
                    Scope::Branch(Uuid::now_v7()),
                    None,
                )
                .await
        ),
        ApplicationError::InvalidInput,
        "a scope must name an existing resource"
    );

    async fn visible(
        pool: &PgPool,
        context: &ExecutionContext,
        after: Option<&str>,
        limit: i64,
    ) -> Result<(Vec<String>, i64), ApplicationError> {
        let mut connection = pool
            .acquire()
            .await
            .map_err(|_| ApplicationError::Infrastructure)?;
        let (_, allowed) =
            policy::allowed_scopes(&mut connection, context, Permission::UsersRead).await?;
        let mut rows = QueryBuilder::new("SELECT name FROM fixture_record WHERE true");
        policy::push_scope_filter(
            &mut rows,
            &allowed,
            "branch_id",
            "warehouse_id",
            Some(("fixture.record", "id")),
        );
        if let Some(after) = after {
            rows.push(" AND name > ").push_bind(after.to_owned());
        }
        rows.push(" ORDER BY name LIMIT ").push_bind(limit);
        let names = rows
            .build_query_scalar()
            .fetch_all(&mut *connection)
            .await
            .map_err(|_| ApplicationError::Infrastructure)?;
        let mut count = QueryBuilder::new("SELECT count(*) FROM fixture_record WHERE true");
        policy::push_scope_filter(&mut count, &allowed, "branch_id", "warehouse_id", None);
        let total = count
            .build_query_scalar()
            .fetch_one(&mut *connection)
            .await
            .map_err(|_| ApplicationError::Infrastructure)?;
        Ok((names, total))
    }

    let (names, total) = visible(&h.pool, &ivan_context, None, 10).await?;
    assert_eq!(
        (names, total),
        (vec!["a1".into(), "a2".into(), "a3".into()], 3)
    );
    let (page, _) = visible(&h.pool, &ivan_context, Some("a2"), 10).await?;
    assert_eq!(page, ["a3"], "pagination stays inside the allowed scope");
    let (all, total) = visible(&h.pool, &h.admin, None, 10).await?;
    assert_eq!((all.len(), total), (4, 4));
    assert_eq!(
        failure(visible(&h.pool, &jade_context, None, 10).await),
        ApplicationError::PermissionDenied,
        "an empty scope grants nothing"
    );
    // A branch grant does not authorize global identity administration.
    assert_eq!(
        failure(h.list_users(&ivan_context).await),
        ApplicationError::PermissionDenied
    );

    // Production accepts only the global scope until scope registries exist.
    let production = Identity::new(
        h.pool.clone(),
        hasher(2),
        IdentityConfig::default(),
        h.mail.clone(),
        Arc::new(GlobalScopeOnly),
    )?;
    assert_eq!(
        failure(
            production
                .grant_permission(
                    &h.admin,
                    &ivan.id.to_string(),
                    Permission::RolesRead.code(),
                    Scope::Branch(branch_a),
                    None
                )
                .await
        ),
        ApplicationError::InvalidInput
    );
    Ok(())
}

async fn login_from(
    identity: &Identity,
    who: &str,
    password: &str,
    address: &str,
) -> Result<LoginOutcome, ApplicationError> {
    identity
        .login(
            &anonymous(),
            LoginInput {
                identifier: who,
                password,
                kind: SessionKind::Browser,
                client: &ClientInfo {
                    user_agent: "identity-tests".into(),
                    address: Some(address.parse().unwrap()),
                },
                replaces: None,
            },
        )
        .await
}

#[sqlx::test(migrations = "../../database/migrations")]
async fn ipv6_clients_are_throttled_per_64_bit_prefix(pool: PgPool) -> TestResult {
    let h = harness(pool).await;
    h.user("quan.ngo").await;
    // A host rotating through its /64 is still one source.
    for host in 1..=5 {
        assert_eq!(
            failure(
                login_from(
                    &h.identity,
                    "quan.ngo",
                    "wrong password entirely",
                    &format!("2001:db8:1:2::{host:x}"),
                )
                .await
            ),
            ApplicationError::Unauthenticated
        );
    }
    assert_eq!(
        failure(login_from(&h.identity, "quan.ngo", PASSWORD, "2001:db8:1:2:ffff::1").await),
        ApplicationError::ResourceExhausted
    );
    // Another /64 is another source.
    assert!(
        login_from(&h.identity, "quan.ngo", PASSWORD, "2001:db8:1:3::1")
            .await
            .is_ok()
    );
    Ok(())
}

#[sqlx::test(migrations = "../../database/migrations")]
async fn username_and_email_share_one_account_limit(pool: PgPool) -> TestResult {
    let h = harness(pool).await;
    let (pat, _) = h.user("pat.mai").await;
    // Twenty failures by username, each from its own source, fill the
    // account-wide allowance without tripping any per-source bucket.
    for source in 0..20 {
        assert_eq!(
            failure(
                login_from(
                    &h.identity,
                    "pat.mai",
                    "wrong password entirely",
                    &format!("198.51.100.{source}"),
                )
                .await
            ),
            ApplicationError::Unauthenticated
        );
    }
    // Switching to the email address does not open a fresh allowance.
    assert_eq!(
        failure(
            login_from(
                &h.identity,
                &pat.email,
                "wrong password entirely",
                "203.0.113.50"
            )
            .await
        ),
        ApplicationError::ResourceExhausted
    );
    assert_eq!(
        failure(login_from(&h.identity, &pat.email, PASSWORD, "203.0.113.51").await),
        ApplicationError::ResourceExhausted
    );
    Ok(())
}

#[sqlx::test(migrations = "../../database/migrations")]
async fn throttle_cleanup_failures_do_not_undo_committed_successes(pool: PgPool) -> TestResult {
    let h = harness(pool).await;
    h.user("olga.ly").await;
    // Make every throttle cleanup (a DELETE) fail after the work has committed.
    sqlx::query(
        "CREATE FUNCTION refuse_throttle_cleanup() RETURNS trigger LANGUAGE plpgsql AS $$
         BEGIN RAISE EXCEPTION 'throttle cleanup unavailable'; END $$",
    )
    .execute(&h.pool)
    .await?;
    sqlx::query(
        "CREATE TRIGGER refuse_throttle_cleanup BEFORE DELETE ON identity_auth_throttle
         FOR EACH ROW EXECUTE FUNCTION refuse_throttle_cleanup()",
    )
    .execute(&h.pool)
    .await?;
    let context = login(&h.identity, "olga.ly", PASSWORD).await?;
    assert!(h.identity.current_user(&context).await.is_ok());
    let session = h
        .identity
        .change_password(&context, PASSWORD, NEW_PASSWORD, &client())
        .await?;
    assert!(!session.token.expose().is_empty());
    assert!(login(&h.identity, "olga.ly", NEW_PASSWORD).await.is_ok());
    let kept: i64 = sqlx::query_scalar("SELECT count(*) FROM identity_auth_throttle")
        .fetch_one(&h.pool)
        .await?;
    assert!(kept > 0, "the buckets were left to expire on their own");
    Ok(())
}

#[sqlx::test(migrations = "../../database/migrations")]
async fn earlier_reset_links_stay_valid_until_one_is_redeemed(pool: PgPool) -> TestResult {
    let h = harness(pool).await;
    let (alice, _) = h.user("alice.tran").await;
    let address = alice.email.clone();
    let reset = |from: &'static str| {
        let (identity, address) = (&h.identity, &address);
        async move {
            identity
                .request_password_reset(
                    &anonymous(),
                    address,
                    &ClientInfo {
                        user_agent: "identity-tests".into(),
                        address: Some(from.parse().unwrap()),
                    },
                )
                .await
        }
    };
    let seen = h.mail.count(&address);
    reset("192.0.2.10").await?;
    let first = h
        .mail
        .next(&address, LinkPurpose::PasswordReset, seen)
        .await;
    // Anyone can ask for another link; it must not cancel the one already sent.
    reset("203.0.113.9").await?;
    let second = h
        .mail
        .next(&address, LinkPurpose::PasswordReset, seen + 1)
        .await;
    assert_ne!(first.expose(), second.expose());
    h.identity
        .complete_password_reset(&anonymous(), first.expose(), NEW_PASSWORD)
        .await?;
    assert_eq!(
        failure(
            h.identity
                .complete_password_reset(&anonymous(), second.expose(), PASSWORD)
                .await
        ),
        ApplicationError::FailedPrecondition,
        "redeeming one link retires the others"
    );
    assert!(login(&h.identity, "alice.tran", NEW_PASSWORD).await.is_ok());

    // One source exhausts only its own allowance for the account...
    for _ in 0..2 {
        reset("203.0.113.9").await?;
    }
    assert_eq!(
        failure(reset("203.0.113.9").await),
        ApplicationError::ResourceExhausted
    );
    reset("192.0.2.10").await?;
    // ...under an account-wide ceiling of ten an hour.
    for from in [
        "198.51.100.1",
        "198.51.100.2",
        "198.51.100.3",
        "198.51.100.4",
        "198.51.100.5",
    ] {
        reset(from).await?;
    }
    assert_eq!(
        failure(reset("198.51.100.6").await),
        ApplicationError::ResourceExhausted
    );
    // Activation plus ten reset links; nothing more is sent.
    h.mail.wait_for(&address, seen + 10).await;
    h.identity.background_idle().await;
    assert_eq!(h.mail.count(&address), seen + 10);
    Ok(())
}

#[sqlx::test(migrations = "../../database/migrations")]
async fn removing_access_requires_delegation_and_dominance(pool: PgPool) -> TestResult {
    let h = harness(pool).await;
    let administrator = h
        .identity
        .list_roles(&h.admin)
        .await?
        .into_iter()
        .find(|role| role.system)
        .unwrap()
        .id;
    let (frank, frank_context) = h.user("frank.do").await;
    let frank_assignment = h.assign(&frank, administrator).await.to_string();

    // Lena holds the whole catalog until tomorrow, and `roles.assign` and
    // `permissions.revoke` permanently.
    let (lena, lena_context) = h.user("lena.ha").await;
    let tomorrow = chrono::Utc::now() + chrono::Duration::days(1);
    for permission in Permission::ALL {
        let permanent = matches!(
            permission,
            Permission::RolesAssign | Permission::PermissionsRevoke
        );
        h.identity
            .grant_permission(
                &h.admin,
                &lena.id.to_string(),
                permission.code(),
                Scope::Global,
                (!permanent).then_some(tomorrow),
            )
            .await?;
    }
    assert_eq!(
        failure(
            h.identity
                .remove_role_assignment(&lena_context, &frank_assignment)
                .await
        ),
        ApplicationError::PermissionDenied,
        "temporary authority cannot strip a permanent administrator"
    );
    assert_eq!(maintenance::active_administrators(&h.pool).await?, 2);

    // The same holds for direct grants: a permanent grant needs a permanent
    // delegator, while one that lapses before Lena's own may be revoked.
    let (nam, _) = h.user("nam.ta").await;
    let permanent = h.grant(&nam, Permission::UsersRead).await;
    assert_eq!(
        failure(
            h.identity
                .revoke_permission(&lena_context, &permanent.to_string())
                .await
        ),
        ApplicationError::PermissionDenied
    );
    let (mai, _) = h.user("mai.lam").await;
    let brief = h
        .identity
        .grant_permission(
            &h.admin,
            &mai.id.to_string(),
            Permission::UsersRead.code(),
            Scope::Global,
            Some(chrono::Utc::now() + chrono::Duration::hours(1)),
        )
        .await?
        .id;
    h.identity
        .revoke_permission(&lena_context, &brief.to_string())
        .await?;

    // Delegating the removed permission is not enough without dominating the holder.
    let (dave, dave_context) = h.user("dave.pham").await;
    let delegator = h
        .role(
            "Delegator",
            &[Permission::RolesAssign, Permission::UsersRead],
        )
        .await;
    h.assign(&dave, delegator).await;
    let (erin, _) = h.user("erin.vo").await;
    let readers = h.role("Readers", &[Permission::UsersRead]).await;
    let erin_readers = h.assign(&erin, readers).await.to_string();
    h.grant(&erin, Permission::AuditRead).await;
    assert_eq!(
        failure(
            h.identity
                .remove_role_assignment(&dave_context, &erin_readers)
                .await
        ),
        ApplicationError::PermissionDenied
    );
    let (gia, _) = h.user("gia.ho").await;
    let gia_readers = h.assign(&gia, readers).await.to_string();
    h.identity
        .remove_role_assignment(&dave_context, &gia_readers)
        .await?;

    // Giving up one's own access is unchanged: Frank may leave the
    // Administrator role while another administrator remains.
    h.identity
        .remove_role_assignment(&frank_context, &frank_assignment)
        .await?;
    assert_eq!(maintenance::active_administrators(&h.pool).await?, 1);
    Ok(())
}

#[sqlx::test(migrations = "../../database/migrations")]
async fn dominance_checks_lock_the_targets_roles(pool: PgPool) -> TestResult {
    let h = harness(pool).await;
    let (nora, _) = h.user("nora.vu").await;
    let readers = h.role("Readers", &[Permission::UsersRead]).await;
    h.assign(&nora, readers).await;

    // Hold Nora's session rows so the command stops after authorizing, with
    // every lock it took still held.
    let mut blocker = h.pool.begin().await?;
    sqlx::query("SELECT 1 FROM identity_sessions WHERE user_id = $1 FOR UPDATE")
        .bind(nora.id)
        .execute(&mut *blocker)
        .await?;
    let (identity, admin, target) = (h.identity.clone(), h.admin, nora.id.to_string());
    let command = tokio::spawn(async move { identity.revoke_user_sessions(&admin, &target).await });
    assert!(
        eventually(async || {
            let waiting: i64 = sqlx::query_scalar(
                "SELECT count(*) FROM pg_stat_activity
                 WHERE datname = current_database() AND wait_event_type = 'Lock'",
            )
            .fetch_one(&h.pool)
            .await
            .unwrap();
            waiting > 0
        })
        .await,
        "the command must wait on the session rows"
    );
    // A role update needs the role FOR UPDATE, which the dominance check holds.
    let mut probe = h.pool.acquire().await?;
    let error = sqlx::query("SELECT 1 FROM identity_roles WHERE id = $1 FOR UPDATE NOWAIT")
        .bind(readers)
        .execute(&mut *probe)
        .await
        .expect_err("the target's role is locked until the command commits");
    assert_eq!(
        error
            .as_database_error()
            .and_then(|error| error.code())
            .as_deref(),
        Some("55P03")
    );
    blocker.rollback().await?;
    assert!(command.await?? >= 1);
    sqlx::query("SELECT 1 FROM identity_roles WHERE id = $1 FOR UPDATE NOWAIT")
        .bind(readers)
        .execute(&mut *probe)
        .await?;
    Ok(())
}
