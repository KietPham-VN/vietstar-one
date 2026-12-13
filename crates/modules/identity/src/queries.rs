//! Identity queries. Each runs its authorization and its reads in one
//! read-only REPEATABLE READ transaction, so the rows returned are those
//! visible when the caller's access was confirmed.

use crate::{
    AssignmentView, AuditView, GrantView, Identity, PageOf, RoleView, Tx, UserView,
    domain::{Permission, ResourceScopes, UserId},
    policy::{self, EffectiveGrant, Lock, Principal, database, verify_principal},
    session::{self, SessionView},
    views,
    views::USER_COLUMNS,
};
use chrono::{DateTime, Utc};
use sqlx::QueryBuilder;
use uuid::Uuid;
use vietstar_application::{
    ApplicationError, KeysetCursor, PageSize, Query, QueryHandler, execute_query,
};
use vietstar_shared_kernel::ExecutionContext;

const DEFAULT_PAGE_SIZE: u32 = 50;
const MAX_PAGE_SIZE: u32 = 200;
const MAX_SEARCH_CHARS: usize = 100;

pub(crate) struct Reader<'a> {
    identity: &'a Identity,
}

pub(crate) struct ReadScope {
    tx: Tx<'static>,
    principal: Principal,
}

impl Reader<'_> {
    /// Opens the read transaction and authorizes in it. `None` means the
    /// query concerns only the caller's own account.
    async fn begin(
        &self,
        context: &ExecutionContext,
        permission: Option<Permission>,
    ) -> Result<ReadScope, ApplicationError> {
        let mut tx = self.identity.pool.begin().await.map_err(database)?;
        sqlx::query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY")
            .execute(tx.as_mut())
            .await
            .map_err(database)?;
        let principal = match permission {
            Some(permission) => {
                policy::require(
                    tx.as_mut(),
                    context,
                    permission,
                    &ResourceScopes::GLOBAL_ONLY,
                    Lock::None,
                )
                .await?
            }
            None => {
                let principal = Principal::from_context(context)?;
                verify_principal(tx.as_mut(), principal, Lock::None).await?;
                principal
            }
        };
        Ok(ReadScope { tx, principal })
    }
}

async fn finish<T>(scope: ReadScope, value: T) -> Result<T, ApplicationError> {
    scope.tx.commit().await.map_err(database)?;
    Ok(value)
}

fn page_size(requested: u32) -> Result<PageSize, ApplicationError> {
    PageSize::new(
        if requested == 0 {
            DEFAULT_PAGE_SIZE
        } else {
            requested
        },
        MAX_PAGE_SIZE,
    )
}

fn user_id(id: Uuid) -> Result<UserId, ApplicationError> {
    UserId::try_from(id).map_err(|_| ApplicationError::NotFound)
}

macro_rules! query {
    ($ty:ty, $output:ty, $name:literal) => {
        impl Query for $ty {
            type Output = $output;
            const NAME: &'static str = $name;

            fn validate(&self) -> Result<(), ApplicationError> {
                Ok(())
            }
        }
    };
}

#[derive(Debug, Clone)]
pub struct CurrentUser {
    pub user: UserView,
    pub grants: Vec<EffectiveGrant>,
    pub session_id: Uuid,
}

pub(crate) struct GetCurrentUser;
query!(GetCurrentUser, CurrentUser, "identity.current_user");

impl QueryHandler<GetCurrentUser> for Reader<'_> {
    type Scope = ReadScope;

    async fn scope(
        &self,
        _: &GetCurrentUser,
        context: &ExecutionContext,
    ) -> Result<ReadScope, ApplicationError> {
        self.begin(context, None).await
    }

    async fn handle(
        &self,
        _: GetCurrentUser,
        mut scope: ReadScope,
    ) -> Result<CurrentUser, ApplicationError> {
        let id = scope.principal.user_id;
        let user = views::load_user(scope.tx.as_mut(), id.as_uuid())
            .await?
            .ok_or(ApplicationError::Unauthenticated)?;
        let grants = policy::effective_grants(scope.tx.as_mut(), id, Lock::None).await?;
        let session_id = scope.principal.session_id.as_uuid();
        finish(
            scope,
            CurrentUser {
                user,
                grants,
                session_id,
            },
        )
        .await
    }
}

pub(crate) struct ListOwnSessions;
query!(
    ListOwnSessions,
    (Vec<SessionView>, Uuid),
    "identity.sessions.list_own"
);

impl QueryHandler<ListOwnSessions> for Reader<'_> {
    type Scope = ReadScope;

    async fn scope(
        &self,
        _: &ListOwnSessions,
        context: &ExecutionContext,
    ) -> Result<ReadScope, ApplicationError> {
        self.begin(context, None).await
    }

    async fn handle(
        &self,
        _: ListOwnSessions,
        mut scope: ReadScope,
    ) -> Result<(Vec<SessionView>, Uuid), ApplicationError> {
        let sessions = session::list_live(scope.tx.as_mut(), scope.principal.user_id).await?;
        let current = scope.principal.session_id.as_uuid();
        finish(scope, (sessions, current)).await
    }
}

pub struct UserFilter<'a> {
    pub page_size: u32,
    pub page_token: &'a str,
    pub search: &'a str,
    /// One of `pending_activation`, `active` or `disabled`; empty for all.
    pub status: &'a str,
}

pub(crate) struct ListUsers {
    size: PageSize,
    after: Option<KeysetCursor<String, Uuid>>,
    pattern: Option<String>,
    status: Option<String>,
}

query!(ListUsers, PageOf<UserView>, "identity.users.list");

impl ListUsers {
    fn parse(filter: &UserFilter<'_>) -> Result<Self, ApplicationError> {
        let search = filter.search.trim().to_lowercase();
        if search.chars().count() > MAX_SEARCH_CHARS {
            return Err(ApplicationError::InvalidInput);
        }
        let status = match filter.status {
            "" => None,
            status @ ("pending_activation" | "active" | "disabled") => Some(status.to_owned()),
            _ => return Err(ApplicationError::InvalidInput),
        };
        let pattern = (!search.is_empty()).then(|| {
            let escaped = search
                .replace('\\', "\\\\")
                .replace('%', "\\%")
                .replace('_', "\\_");
            format!("%{escaped}%")
        });
        let cursor_scope = Self::cursor_scope(status.as_deref(), pattern.as_deref());
        let after = (!filter.page_token.is_empty())
            .then(|| KeysetCursor::decode(filter.page_token, &cursor_scope))
            .transpose()?;
        Ok(Self {
            size: page_size(filter.page_size)?,
            after,
            pattern,
            status,
        })
    }

    fn cursor_scope(status: Option<&str>, pattern: Option<&str>) -> String {
        serde_json::json!(["users-v1", status, pattern]).to_string()
    }
}

impl QueryHandler<ListUsers> for Reader<'_> {
    type Scope = ReadScope;

    async fn scope(
        &self,
        _: &ListUsers,
        context: &ExecutionContext,
    ) -> Result<ReadScope, ApplicationError> {
        self.begin(context, Some(Permission::UsersRead)).await
    }

    async fn handle(
        &self,
        query: ListUsers,
        mut scope: ReadScope,
    ) -> Result<PageOf<UserView>, ApplicationError> {
        let mut builder = QueryBuilder::new(format!(
            "SELECT {USER_COLUMNS} FROM identity_users WHERE true"
        ));
        if let Some(status) = &query.status {
            builder.push(" AND status = ").push_bind(status.clone());
        }
        if let Some(pattern) = &query.pattern {
            builder
                .push(" AND (username LIKE ")
                .push_bind(pattern.clone())
                .push(" OR email LIKE ")
                .push_bind(pattern.clone())
                .push(" OR lower(display_name) LIKE ")
                .push_bind(pattern.clone())
                .push(")");
        }
        if let Some(after) = &query.after {
            builder
                .push(" AND (username, id) > (")
                .push_bind(after.sort_key.clone())
                .push(", ")
                .push_bind(after.tie_breaker)
                .push(")");
        }
        builder
            .push(" ORDER BY username, id LIMIT ")
            .push_bind(query.size.fetch_limit());
        let mut rows: Vec<UserView> = builder
            .build_query_as()
            .fetch_all(scope.tx.as_mut())
            .await
            .map_err(database)?;
        let next_page_token = if rows.len() > query.size.get() as usize {
            rows.truncate(query.size.get() as usize);
            let last = rows.last().ok_or(ApplicationError::Internal)?;
            Some(
                KeysetCursor {
                    sort_key: last.username.clone(),
                    tie_breaker: last.id,
                }
                .encode(&ListUsers::cursor_scope(
                    query.status.as_deref(),
                    query.pattern.as_deref(),
                ))?,
            )
        } else {
            None
        };
        finish(
            scope,
            PageOf {
                items: rows,
                next_page_token,
            },
        )
        .await
    }
}

pub(crate) struct GetUser(Uuid);
query!(GetUser, UserView, "identity.users.get");

impl QueryHandler<GetUser> for Reader<'_> {
    type Scope = ReadScope;

    async fn scope(
        &self,
        _: &GetUser,
        context: &ExecutionContext,
    ) -> Result<ReadScope, ApplicationError> {
        self.begin(context, Some(Permission::UsersRead)).await
    }

    async fn handle(
        &self,
        query: GetUser,
        mut scope: ReadScope,
    ) -> Result<UserView, ApplicationError> {
        let user = views::load_user(scope.tx.as_mut(), query.0)
            .await?
            .ok_or(ApplicationError::NotFound)?;
        finish(scope, user).await
    }
}

pub(crate) struct ListRoles;
query!(ListRoles, Vec<RoleView>, "identity.roles.list");

impl QueryHandler<ListRoles> for Reader<'_> {
    type Scope = ReadScope;

    async fn scope(
        &self,
        _: &ListRoles,
        context: &ExecutionContext,
    ) -> Result<ReadScope, ApplicationError> {
        self.begin(context, Some(Permission::RolesRead)).await
    }

    async fn handle(
        &self,
        _: ListRoles,
        mut scope: ReadScope,
    ) -> Result<Vec<RoleView>, ApplicationError> {
        let roles = views::list_roles(scope.tx.as_mut()).await?;
        finish(scope, roles).await
    }
}

pub(crate) struct GetRole(Uuid);
query!(GetRole, RoleView, "identity.roles.get");

impl QueryHandler<GetRole> for Reader<'_> {
    type Scope = ReadScope;

    async fn scope(
        &self,
        _: &GetRole,
        context: &ExecutionContext,
    ) -> Result<ReadScope, ApplicationError> {
        self.begin(context, Some(Permission::RolesRead)).await
    }

    async fn handle(
        &self,
        query: GetRole,
        mut scope: ReadScope,
    ) -> Result<RoleView, ApplicationError> {
        let role = views::load_role(scope.tx.as_mut(), query.0)
            .await?
            .ok_or(ApplicationError::NotFound)?;
        finish(scope, role).await
    }
}

pub(crate) struct ListRoleAssignments(Uuid);
query!(
    ListRoleAssignments,
    Vec<AssignmentView>,
    "identity.roles.list_assignments"
);

impl QueryHandler<ListRoleAssignments> for Reader<'_> {
    type Scope = ReadScope;

    async fn scope(
        &self,
        _: &ListRoleAssignments,
        context: &ExecutionContext,
    ) -> Result<ReadScope, ApplicationError> {
        self.begin(context, Some(Permission::RolesRead)).await
    }

    async fn handle(
        &self,
        query: ListRoleAssignments,
        mut scope: ReadScope,
    ) -> Result<Vec<AssignmentView>, ApplicationError> {
        let assignments = views::list_assignments(scope.tx.as_mut(), query.0).await?;
        finish(scope, assignments).await
    }
}

pub(crate) struct ListPermissions;
query!(
    ListPermissions,
    Vec<Permission>,
    "identity.permissions.list"
);

impl QueryHandler<ListPermissions> for Reader<'_> {
    type Scope = ReadScope;

    async fn scope(
        &self,
        _: &ListPermissions,
        context: &ExecutionContext,
    ) -> Result<ReadScope, ApplicationError> {
        self.begin(context, Some(Permission::PermissionsRead)).await
    }

    async fn handle(
        &self,
        _: ListPermissions,
        scope: ReadScope,
    ) -> Result<Vec<Permission>, ApplicationError> {
        let mut catalog = Permission::ALL.to_vec();
        catalog.sort_by_key(|permission| permission.code());
        finish(scope, catalog).await
    }
}

pub(crate) struct ListPermissionGrants(Uuid);
query!(
    ListPermissionGrants,
    Vec<GrantView>,
    "identity.permissions.list_grants"
);

impl QueryHandler<ListPermissionGrants> for Reader<'_> {
    type Scope = ReadScope;

    async fn scope(
        &self,
        _: &ListPermissionGrants,
        context: &ExecutionContext,
    ) -> Result<ReadScope, ApplicationError> {
        self.begin(context, Some(Permission::PermissionsRead)).await
    }

    async fn handle(
        &self,
        query: ListPermissionGrants,
        mut scope: ReadScope,
    ) -> Result<Vec<GrantView>, ApplicationError> {
        let grants = views::list_grants(scope.tx.as_mut(), query.0).await?;
        finish(scope, grants).await
    }
}

/// Anyone may read their own effective permissions; reading another user's
/// requires `identity.permissions.read`.
pub(crate) struct GetEffectivePermissions(Uuid);
query!(
    GetEffectivePermissions,
    Vec<EffectiveGrant>,
    "identity.permissions.effective"
);

impl QueryHandler<GetEffectivePermissions> for Reader<'_> {
    type Scope = ReadScope;

    async fn scope(
        &self,
        query: &GetEffectivePermissions,
        context: &ExecutionContext,
    ) -> Result<ReadScope, ApplicationError> {
        let own = Principal::from_context(context)?.user_id.as_uuid() == query.0;
        self.begin(context, (!own).then_some(Permission::PermissionsRead))
            .await
    }

    async fn handle(
        &self,
        query: GetEffectivePermissions,
        mut scope: ReadScope,
    ) -> Result<Vec<EffectiveGrant>, ApplicationError> {
        let grants =
            policy::effective_grants(scope.tx.as_mut(), user_id(query.0)?, Lock::None).await?;
        finish(scope, grants).await
    }
}

pub(crate) struct ListAuditRecords {
    size: PageSize,
    after: Option<KeysetCursor<DateTime<Utc>, Uuid>>,
    resource: Option<Uuid>,
}

query!(ListAuditRecords, PageOf<AuditView>, "identity.audit.list");

impl ListAuditRecords {
    fn cursor_scope(resource: Option<Uuid>) -> String {
        serde_json::json!(["audit-v1", resource]).to_string()
    }
}

impl QueryHandler<ListAuditRecords> for Reader<'_> {
    type Scope = ReadScope;

    async fn scope(
        &self,
        _: &ListAuditRecords,
        context: &ExecutionContext,
    ) -> Result<ReadScope, ApplicationError> {
        self.begin(context, Some(Permission::AuditRead)).await
    }

    /// Only identity records; other modules will expose their own audit reads.
    async fn handle(
        &self,
        query: ListAuditRecords,
        mut scope: ReadScope,
    ) -> Result<PageOf<AuditView>, ApplicationError> {
        let mut builder = QueryBuilder::new(
            "SELECT id, action, resource_type, resource_id, actor_id, request_id, correlation_id,
                    occurred_at
             FROM audit_records WHERE resource_type LIKE 'identity.%'",
        );
        if let Some(resource) = query.resource {
            builder.push(" AND resource_id = ").push_bind(resource);
        }
        if let Some(after) = &query.after {
            builder
                .push(" AND (occurred_at, id) < (")
                .push_bind(after.sort_key)
                .push(", ")
                .push_bind(after.tie_breaker)
                .push(")");
        }
        builder
            .push(" ORDER BY occurred_at DESC, id DESC LIMIT ")
            .push_bind(query.size.fetch_limit());
        let mut rows: Vec<AuditView> = builder
            .build_query_as()
            .fetch_all(scope.tx.as_mut())
            .await
            .map_err(database)?;
        let next_page_token = if rows.len() > query.size.get() as usize {
            rows.truncate(query.size.get() as usize);
            let last = rows.last().ok_or(ApplicationError::Internal)?;
            Some(
                KeysetCursor {
                    sort_key: last.occurred_at,
                    tie_breaker: last.id,
                }
                .encode(&ListAuditRecords::cursor_scope(query.resource))?,
            )
        } else {
            None
        };
        finish(
            scope,
            PageOf {
                items: rows,
                next_page_token,
            },
        )
        .await
    }
}

fn parse_id(value: &str) -> Result<Uuid, ApplicationError> {
    Uuid::try_parse(value.trim()).map_err(|_| ApplicationError::InvalidInput)
}

impl Identity {
    fn reader(&self) -> Reader<'_> {
        Reader { identity: self }
    }

    pub async fn current_user(
        &self,
        context: &ExecutionContext,
    ) -> Result<CurrentUser, ApplicationError> {
        execute_query(&self.reader(), GetCurrentUser, context).await
    }

    /// The caller's live sessions and the ID of the current one.
    pub async fn list_own_sessions(
        &self,
        context: &ExecutionContext,
    ) -> Result<(Vec<SessionView>, Uuid), ApplicationError> {
        execute_query(&self.reader(), ListOwnSessions, context).await
    }

    pub async fn list_users(
        &self,
        context: &ExecutionContext,
        filter: UserFilter<'_>,
    ) -> Result<PageOf<UserView>, ApplicationError> {
        execute_query(&self.reader(), ListUsers::parse(&filter)?, context).await
    }

    pub async fn get_user(
        &self,
        context: &ExecutionContext,
        user_id: &str,
    ) -> Result<UserView, ApplicationError> {
        execute_query(&self.reader(), GetUser(parse_id(user_id)?), context).await
    }

    pub async fn list_roles(
        &self,
        context: &ExecutionContext,
    ) -> Result<Vec<RoleView>, ApplicationError> {
        execute_query(&self.reader(), ListRoles, context).await
    }

    pub async fn get_role(
        &self,
        context: &ExecutionContext,
        role_id: &str,
    ) -> Result<RoleView, ApplicationError> {
        execute_query(&self.reader(), GetRole(parse_id(role_id)?), context).await
    }

    pub async fn list_role_assignments(
        &self,
        context: &ExecutionContext,
        user_id: &str,
    ) -> Result<Vec<AssignmentView>, ApplicationError> {
        execute_query(
            &self.reader(),
            ListRoleAssignments(parse_id(user_id)?),
            context,
        )
        .await
    }

    pub async fn list_permissions(
        &self,
        context: &ExecutionContext,
    ) -> Result<Vec<Permission>, ApplicationError> {
        execute_query(&self.reader(), ListPermissions, context).await
    }

    pub async fn list_permission_grants(
        &self,
        context: &ExecutionContext,
        user_id: &str,
    ) -> Result<Vec<GrantView>, ApplicationError> {
        execute_query(
            &self.reader(),
            ListPermissionGrants(parse_id(user_id)?),
            context,
        )
        .await
    }

    pub async fn effective_permissions(
        &self,
        context: &ExecutionContext,
        user_id: &str,
    ) -> Result<Vec<EffectiveGrant>, ApplicationError> {
        execute_query(
            &self.reader(),
            GetEffectivePermissions(parse_id(user_id)?),
            context,
        )
        .await
    }

    pub async fn list_audit_records(
        &self,
        context: &ExecutionContext,
        page_size: u32,
        page_token: &str,
        resource_id: &str,
    ) -> Result<PageOf<AuditView>, ApplicationError> {
        let resource = (!resource_id.trim().is_empty())
            .then(|| parse_id(resource_id))
            .transpose()?;
        let after = (!page_token.is_empty())
            .then(|| KeysetCursor::decode(page_token, &ListAuditRecords::cursor_scope(resource)))
            .transpose()?;
        let query = ListAuditRecords {
            size: self::page_size(page_size)?,
            after,
            resource,
        };
        execute_query(&self.reader(), query, context).await
    }
}
