//! Shared fixtures for the tests in this binary.

pub(crate) use sqlx::{PgConnection, PgPool, QueryBuilder};

pub(crate) use std::{
    fmt::Debug,
    sync::{Arc, Mutex},
};

pub(crate) use uuid::Uuid;

pub(crate) use vietstar_application::ApplicationError;

pub(crate) use vietstar_identity::{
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

pub(crate) use vietstar_shared_kernel::{
    Actor, CorrelationId, ExecutionContext, PrincipalId, RequestId,
};

pub(crate) type TestResult = Result<(), Box<dyn std::error::Error + Send + Sync>>;

pub(crate) const ADMIN: &str = "root.admin";

pub(crate) const ADMIN_PASSWORD: &str = "correct horse battery staple";

pub(crate) const PASSWORD: &str = "a quiet harbour at dawn";

pub(crate) const NEW_PASSWORD: &str = "lanterns over the river";

#[derive(Default)]
pub(crate) struct Mailbox(pub(crate) Mutex<Vec<LinkMail>>);

impl MailSink for Mailbox {
    fn deliver(&self, mail: LinkMail) {
        self.0.lock().unwrap().push(mail);
    }
}

impl Mailbox {
    pub(crate) fn count(&self, address: &str) -> usize {
        self.0
            .lock()
            .unwrap()
            .iter()
            .filter(|mail| mail.to.as_str() == address)
            .count()
    }

    pub(crate) fn last(&self, address: &str, purpose: LinkPurpose) -> SecretToken {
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
    pub(crate) async fn wait_for(&self, address: &str, count: usize) {
        for _ in 0..100 {
            if self.count(address) >= count {
                return;
            }
            tokio::time::sleep(std::time::Duration::from_millis(50)).await;
        }
        panic!("expected {count} emails to {address}");
    }

    pub(crate) async fn next(
        &self,
        address: &str,
        purpose: LinkPurpose,
        seen: usize,
    ) -> SecretToken {
        self.wait_for(address, seen + 1).await;
        self.last(address, purpose)
    }
}

/// Polls for effects written after the response, such as failure audits.
pub(crate) async fn eventually(mut check: impl AsyncFnMut() -> bool) -> bool {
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
pub(crate) struct FixtureBranches;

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

pub(crate) struct Harness {
    pub(crate) pool: PgPool,
    pub(crate) identity: Identity,
    pub(crate) mail: Arc<Mailbox>,
    pub(crate) admin: ExecutionContext,
    pub(crate) admin_id: Uuid,
}

pub(crate) fn anonymous() -> ExecutionContext {
    ExecutionContext::new(
        RequestId::generate(),
        CorrelationId::generate(),
        None,
        Actor::Anonymous,
    )
}

pub(crate) fn client() -> ClientInfo {
    ClientInfo {
        user_agent: "identity-tests".into(),
        address: Some("192.0.2.10".parse().unwrap()),
    }
}

pub(crate) fn hasher(iterations: u32) -> Arc<PasswordHasher> {
    Arc::new(
        PasswordHasher::new(HashingConfig {
            iterations,
            max_concurrent: 4,
            ..HashingConfig::default()
        })
        .unwrap(),
    )
}

pub(crate) fn failure<T: Debug>(result: Result<T, ApplicationError>) -> ApplicationError {
    result.expect_err("the operation must fail")
}

pub(crate) fn principal(outcome: &LoginOutcome) -> ExecutionContext {
    ExecutionContext::new(
        RequestId::generate(),
        CorrelationId::generate(),
        None,
        Actor::Principal(PrincipalId::try_from(outcome.user.id).unwrap()),
    )
    .with_session(outcome.session.id)
}

pub(crate) async fn login_outcome(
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

pub(crate) async fn login(
    identity: &Identity,
    who: &str,
    password: &str,
) -> Result<ExecutionContext, ApplicationError> {
    login_outcome(identity, who, password)
        .await
        .map(|outcome| principal(&outcome))
}

pub(crate) async fn harness_with(pool: PgPool, scopes: Arc<dyn ScopeRegistry>) -> Harness {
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

pub(crate) async fn harness(pool: PgPool) -> Harness {
    harness_with(pool, Arc::new(GlobalScopeOnly)).await
}

impl Harness {
    pub(crate) async fn pending(&self, name: &str) -> UserView {
        self.pending_by(&self.admin, name).await
    }

    pub(crate) async fn pending_by(&self, creator: &ExecutionContext, name: &str) -> UserView {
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
    pub(crate) async fn user(&self, name: &str) -> (UserView, ExecutionContext) {
        self.user_by(&self.admin, name).await
    }

    /// Like `user`, created by `creator` (for tests where the root
    /// administrator may have lost its access).
    pub(crate) async fn user_by(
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

    pub(crate) async fn role(&self, name: &str, permissions: &[Permission]) -> Uuid {
        let codes: Vec<String> = permissions.iter().map(|p| p.code().to_owned()).collect();
        self.identity
            .create_role(&self.admin, name, "", &codes, None)
            .await
            .unwrap()
            .id
    }

    pub(crate) async fn assign(&self, user: &UserView, role: Uuid) -> Uuid {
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

    pub(crate) async fn grant(&self, user: &UserView, permission: Permission) -> Uuid {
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

    pub(crate) async fn list_users(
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

    pub(crate) async fn audit_count(&self, action: &str) -> i64 {
        sqlx::query_scalar("SELECT count(*) FROM audit_records WHERE action = $1")
            .bind(action)
            .fetch_one(&self.pool)
            .await
            .unwrap()
    }
}
