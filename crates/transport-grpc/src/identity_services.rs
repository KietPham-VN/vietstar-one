//! gRPC services for identity and access management. Handlers only translate
//! between protobuf and the identity module; authorization happens inside the
//! module's commands and queries.

use crate::{
    application_status,
    identity::v1::{
        self as pb, audit_service_server::AuditService, auth_service_server::AuthService,
        permission_service_server::PermissionService, role_service_server::RoleService,
        session_service_server::SessionService, user_service_server::UserService,
    },
    web_security::{Authenticator, Csrf, Transport, no_store, set_cookie},
};
use chrono::{DateTime, Utc};
use prost_types::Timestamp;
use tonic::{Request, Response, Status};
use uuid::Uuid;
use vietstar_application::ApplicationError;
use vietstar_identity::{
    AssignmentView, AuditView, GrantView, LoginInput, NewUser, RoleView, UserFilter, UserView,
    domain::Scope,
    policy::{EffectiveGrant, GrantSource},
    session::{NewSession, SessionKind},
};

type Reply<T> = Result<Response<T>, Status>;

fn status(error: ApplicationError) -> Status {
    application_status(error)
}

fn timestamp(value: DateTime<Utc>) -> Timestamp {
    Timestamp {
        seconds: value.timestamp(),
        nanos: i32::try_from(value.timestamp_subsec_nanos()).unwrap_or(0),
    }
}

fn from_timestamp(value: Option<Timestamp>) -> Result<Option<DateTime<Utc>>, Status> {
    value
        .map(|value| {
            u32::try_from(value.nanos)
                .ok()
                .and_then(|nanos| DateTime::from_timestamp(value.seconds, nanos))
                .ok_or_else(|| status(ApplicationError::InvalidInput))
        })
        .transpose()
}

fn user(view: UserView) -> pb::User {
    // The database allows only these three values; anything else is reported
    // as unspecified rather than passed off as a pending account.
    let status = match view.status.as_str() {
        "pending_activation" => pb::UserStatus::PendingActivation,
        "active" => pb::UserStatus::Active,
        "disabled" => pb::UserStatus::Disabled,
        _ => pb::UserStatus::Unspecified,
    };
    pb::User {
        id: view.id.to_string(),
        username: view.username,
        email: view.email,
        display_name: view.display_name,
        status: status.into(),
        version: view.version,
        created_at: Some(timestamp(view.created_at)),
        updated_at: Some(timestamp(view.updated_at)),
    }
}

fn scope(value: &Scope) -> pb::Scope {
    let (kind, resource_type, id) = match value {
        Scope::Global => (pb::ScopeKind::Global, String::new(), None),
        Scope::Branch(id) => (pb::ScopeKind::Branch, String::new(), Some(id)),
        Scope::Warehouse(id) => (pb::ScopeKind::Warehouse, String::new(), Some(id)),
        Scope::Resource { resource_type, id } => {
            (pb::ScopeKind::Resource, resource_type.clone(), Some(id))
        }
    };
    pb::Scope {
        kind: kind.into(),
        resource_id: id.map(Uuid::to_string).unwrap_or_default(),
        resource_type,
    }
}

fn parse_scope(value: Option<pb::Scope>) -> Result<Scope, Status> {
    let invalid = || status(ApplicationError::InvalidInput);
    let value = value.ok_or_else(invalid)?;
    let id = || Uuid::try_parse(&value.resource_id).map_err(|_| invalid());
    match pb::ScopeKind::try_from(value.kind).map_err(|_| invalid())? {
        pb::ScopeKind::Global if value.resource_id.is_empty() && value.resource_type.is_empty() => {
            Ok(Scope::Global)
        }
        pb::ScopeKind::Branch if value.resource_type.is_empty() => Ok(Scope::Branch(id()?)),
        pb::ScopeKind::Warehouse if value.resource_type.is_empty() => Ok(Scope::Warehouse(id()?)),
        pb::ScopeKind::Resource => {
            Scope::resource(&value.resource_type, id()?).map_err(|_| invalid())
        }
        _ => Err(invalid()),
    }
}

fn effective(grant: EffectiveGrant) -> pb::EffectivePermission {
    let (source, source_id, source_name) = match grant.source {
        GrantSource::Role { id, name } => (pb::GrantSource::Role, id, name),
        GrantSource::Direct { id } => (pb::GrantSource::Direct, id, String::new()),
    };
    pb::EffectivePermission {
        code: grant.permission.code().to_owned(),
        scope: Some(scope(&grant.scope)),
        source: source.into(),
        source_id: source_id.to_string(),
        source_name,
        expires_at: grant.expires_at.map(timestamp),
    }
}

fn role(view: RoleView) -> pb::Role {
    pb::Role {
        id: view.id.to_string(),
        name: view.name,
        description: view.description,
        permission_codes: view.permission_codes,
        system: view.system,
        version: view.version,
    }
}

fn assignment(view: AssignmentView) -> pb::RoleAssignment {
    pb::RoleAssignment {
        id: view.id.to_string(),
        user_id: view.user_id.to_string(),
        role_id: view.role_id.to_string(),
        role_name: view.role_name,
        scope: Some(scope(&view.scope)),
        granted_at: Some(timestamp(view.granted_at)),
        expires_at: view.expires_at.map(timestamp),
    }
}

fn grant(view: GrantView) -> pb::PermissionGrant {
    pb::PermissionGrant {
        id: view.id.to_string(),
        user_id: view.user_id.to_string(),
        code: view.code,
        scope: Some(scope(&view.scope)),
        granted_at: Some(timestamp(view.granted_at)),
        expires_at: view.expires_at.map(timestamp),
    }
}

fn audit_record(view: AuditView) -> pb::AuditRecord {
    pb::AuditRecord {
        id: view.id.to_string(),
        action: view.action,
        resource_type: view.resource_type,
        resource_id: view.resource_id.to_string(),
        actor_id: view.actor_id.map(|id| id.to_string()).unwrap_or_default(),
        request_id: view.request_id.to_string(),
        correlation_id: view.correlation_id.to_string(),
        occurred_at: Some(timestamp(view.occurred_at)),
    }
}

fn page_size(value: i32) -> Result<u32, Status> {
    u32::try_from(value).map_err(|_| status(ApplicationError::InvalidInput))
}

fn idempotency_key(value: &str) -> Option<&str> {
    (!value.is_empty()).then_some(value)
}

impl Authenticator {
    fn session_cookie(&self, session: &NewSession) -> String {
        let remaining = (session.absolute_expires_at - Utc::now())
            .to_std()
            .unwrap_or_default();
        self.web().session_cookie(&session.token, remaining)
    }
}

#[tonic::async_trait]
impl AuthService for Authenticator {
    /// Browser login over gRPC-Web. The session token is set as an HttpOnly
    /// cookie and never appears in the response body.
    async fn login(&self, request: Request<pb::LoginRequest>) -> Reply<pb::LoginResponse> {
        let caller = self.anonymous(&request)?;
        if caller.transport != Transport::Web {
            return Err(status(ApplicationError::FailedPrecondition));
        }
        let body = request.into_inner();
        let outcome = self
            .identity()
            .login(
                &caller.context,
                LoginInput {
                    identifier: &body.identifier,
                    password: &body.password,
                    kind: SessionKind::Browser,
                    client: &caller.client,
                    replaces: caller.presented_cookie.as_ref(),
                },
            )
            .await
            .map_err(status)?;
        let mut response = Response::new(pb::LoginResponse {
            user: Some(user(outcome.user)),
            csrf_token: outcome.session.token.csrf_token(),
        });
        set_cookie(&mut response, &self.session_cookie(&outcome.session))?;
        Ok(response)
    }

    /// Native login. The bearer token is returned once, in the body.
    async fn native_login(
        &self,
        request: Request<pb::NativeLoginRequest>,
    ) -> Reply<pb::NativeLoginResponse> {
        let caller = self.anonymous(&request)?;
        if caller.transport != Transport::Native {
            return Err(status(ApplicationError::FailedPrecondition));
        }
        let body = request.into_inner();
        let outcome = self
            .identity()
            .login(
                &caller.context,
                LoginInput {
                    identifier: &body.identifier,
                    password: &body.password,
                    kind: SessionKind::Native,
                    client: &caller.client,
                    replaces: None,
                },
            )
            .await
            .map_err(status)?;
        let mut response = Response::new(pb::NativeLoginResponse {
            user: Some(user(outcome.user)),
            session_token: outcome.session.token.expose().to_owned(),
            absolute_expires_at: Some(timestamp(outcome.session.absolute_expires_at)),
        });
        no_store(&mut response);
        Ok(response)
    }

    async fn logout(&self, request: Request<pb::LogoutRequest>) -> Reply<pb::LogoutResponse> {
        let caller = self.caller(&request, Csrf::Required).await?;
        self.identity()
            .logout(&caller.context)
            .await
            .map_err(status)?;
        let mut response = Response::new(pb::LogoutResponse {});
        if caller.transport == Transport::Web {
            set_cookie(&mut response, &self.web().clear_cookie())?;
        }
        Ok(response)
    }

    async fn logout_all(
        &self,
        request: Request<pb::LogoutAllRequest>,
    ) -> Reply<pb::LogoutAllResponse> {
        let caller = self.caller(&request, Csrf::Required).await?;
        let revoked = self
            .identity()
            .logout_all(&caller.context)
            .await
            .map_err(status)?;
        let mut response = Response::new(pb::LogoutAllResponse {
            revoked_sessions: i64::try_from(revoked).unwrap_or(i64::MAX),
        });
        if caller.transport == Transport::Web {
            set_cookie(&mut response, &self.web().clear_cookie())?;
        }
        Ok(response)
    }

    async fn get_current_user(
        &self,
        request: Request<pb::GetCurrentUserRequest>,
    ) -> Reply<pb::GetCurrentUserResponse> {
        let caller = self.caller(&request, Csrf::Exempt).await?;
        let current = self
            .identity()
            .current_user(&caller.context)
            .await
            .map_err(status)?;
        let csrf_token = match caller.transport {
            Transport::Web => caller.token.csrf_token(),
            Transport::Native => String::new(),
        };
        let mut response = Response::new(pb::GetCurrentUserResponse {
            user: Some(user(current.user)),
            permissions: current.grants.into_iter().map(effective).collect(),
            csrf_token,
        });
        no_store(&mut response);
        Ok(response)
    }

    async fn change_password(
        &self,
        request: Request<pb::ChangePasswordRequest>,
    ) -> Reply<pb::ChangePasswordResponse> {
        let caller = self.caller(&request, Csrf::Required).await?;
        let body = request.into_inner();
        let session = self
            .identity()
            .change_password(
                &caller.context,
                &body.current_password,
                &body.new_password,
                &caller.client,
            )
            .await
            .map_err(status)?;
        match caller.transport {
            Transport::Web => {
                let mut response = Response::new(pb::ChangePasswordResponse {
                    csrf_token: session.token.csrf_token(),
                    session_token: String::new(),
                });
                set_cookie(&mut response, &self.session_cookie(&session))?;
                Ok(response)
            }
            Transport::Native => {
                let mut response = Response::new(pb::ChangePasswordResponse {
                    csrf_token: String::new(),
                    session_token: session.token.expose().to_owned(),
                });
                no_store(&mut response);
                Ok(response)
            }
        }
    }

    async fn request_password_reset(
        &self,
        request: Request<pb::RequestPasswordResetRequest>,
    ) -> Reply<pb::RequestPasswordResetResponse> {
        let caller = self.anonymous(&request)?;
        self.identity()
            .request_password_reset(
                &caller.context,
                &request.get_ref().identifier,
                &caller.client,
            )
            .await
            .map_err(status)?;
        Ok(Response::new(pb::RequestPasswordResetResponse {}))
    }

    async fn complete_password_reset(
        &self,
        request: Request<pb::CompletePasswordResetRequest>,
    ) -> Reply<pb::CompletePasswordResetResponse> {
        let caller = self.anonymous(&request)?;
        let body = request.into_inner();
        self.identity()
            .complete_password_reset(&caller.context, &body.token, &body.new_password)
            .await
            .map_err(status)?;
        Ok(Response::new(pb::CompletePasswordResetResponse {}))
    }

    async fn activate_account(
        &self,
        request: Request<pb::ActivateAccountRequest>,
    ) -> Reply<pb::ActivateAccountResponse> {
        let caller = self.anonymous(&request)?;
        let body = request.into_inner();
        self.identity()
            .activate_account(&caller.context, &body.token, &body.new_password)
            .await
            .map_err(status)?;
        Ok(Response::new(pb::ActivateAccountResponse {}))
    }
}

#[tonic::async_trait]
impl SessionService for Authenticator {
    async fn list_sessions(
        &self,
        request: Request<pb::ListSessionsRequest>,
    ) -> Reply<pb::ListSessionsResponse> {
        let caller = self.caller(&request, Csrf::Required).await?;
        let (sessions, current) = self
            .identity()
            .list_own_sessions(&caller.context)
            .await
            .map_err(status)?;
        let sessions = sessions
            .into_iter()
            .map(|session| pb::Session {
                current: session.id == current,
                id: session.id.to_string(),
                kind: if session.kind == "native" {
                    pb::SessionKind::Native
                } else {
                    pb::SessionKind::Browser
                }
                .into(),
                created_at: Some(timestamp(session.created_at)),
                last_seen_at: Some(timestamp(session.last_seen_at)),
                idle_expires_at: Some(timestamp(session.idle_expires_at)),
                absolute_expires_at: Some(timestamp(session.absolute_expires_at)),
                user_agent: session.user_agent,
            })
            .collect();
        Ok(Response::new(pb::ListSessionsResponse { sessions }))
    }

    async fn revoke_session(
        &self,
        request: Request<pb::RevokeSessionRequest>,
    ) -> Reply<pb::RevokeSessionResponse> {
        let caller = self.caller(&request, Csrf::Required).await?;
        self.identity()
            .revoke_own_session(&caller.context, &request.get_ref().session_id)
            .await
            .map_err(status)?;
        Ok(Response::new(pb::RevokeSessionResponse {}))
    }

    async fn revoke_user_sessions(
        &self,
        request: Request<pb::RevokeUserSessionsRequest>,
    ) -> Reply<pb::RevokeUserSessionsResponse> {
        let caller = self.caller(&request, Csrf::Required).await?;
        let revoked = self
            .identity()
            .revoke_user_sessions(&caller.context, &request.get_ref().user_id)
            .await
            .map_err(status)?;
        Ok(Response::new(pb::RevokeUserSessionsResponse {
            revoked_sessions: i64::try_from(revoked).unwrap_or(i64::MAX),
        }))
    }
}

#[tonic::async_trait]
impl UserService for Authenticator {
    async fn list_users(
        &self,
        request: Request<pb::ListUsersRequest>,
    ) -> Reply<pb::ListUsersResponse> {
        let caller = self.caller(&request, Csrf::Required).await?;
        let body = request.into_inner();
        let status_filter = match pb::UserStatus::try_from(body.status) {
            Ok(pb::UserStatus::Unspecified) => "",
            Ok(pb::UserStatus::PendingActivation) => "pending_activation",
            Ok(pb::UserStatus::Active) => "active",
            Ok(pb::UserStatus::Disabled) => "disabled",
            Err(_) => return Err(status(ApplicationError::InvalidInput)),
        };
        let page = self
            .identity()
            .list_users(
                &caller.context,
                UserFilter {
                    page_size: page_size(body.page_size)?,
                    page_token: &body.page_token,
                    search: &body.search,
                    status: status_filter,
                },
            )
            .await
            .map_err(status)?;
        Ok(Response::new(pb::ListUsersResponse {
            users: page.items.into_iter().map(user).collect(),
            next_page_token: page.next_page_token.unwrap_or_default(),
        }))
    }

    async fn get_user(&self, request: Request<pb::GetUserRequest>) -> Reply<pb::GetUserResponse> {
        let caller = self.caller(&request, Csrf::Required).await?;
        let found = self
            .identity()
            .get_user(&caller.context, &request.get_ref().user_id)
            .await
            .map_err(status)?;
        Ok(Response::new(pb::GetUserResponse {
            user: Some(user(found)),
        }))
    }

    async fn create_user(
        &self,
        request: Request<pb::CreateUserRequest>,
    ) -> Reply<pb::CreateUserResponse> {
        let caller = self.caller(&request, Csrf::Required).await?;
        let body = request.into_inner();
        let created = self
            .identity()
            .create_user(
                &caller.context,
                NewUser {
                    username: &body.username,
                    email: &body.email,
                    display_name: &body.display_name,
                },
                idempotency_key(&body.idempotency_key),
            )
            .await
            .map_err(status)?;
        Ok(Response::new(pb::CreateUserResponse {
            user: Some(user(created)),
        }))
    }

    async fn update_user(
        &self,
        request: Request<pb::UpdateUserRequest>,
    ) -> Reply<pb::UpdateUserResponse> {
        let caller = self.caller(&request, Csrf::Required).await?;
        let body = request.into_inner();
        let updated = self
            .identity()
            .update_user(
                &caller.context,
                &body.user_id,
                body.expected_version,
                &body.email,
                &body.display_name,
            )
            .await
            .map_err(status)?;
        Ok(Response::new(pb::UpdateUserResponse {
            user: Some(user(updated)),
        }))
    }

    async fn disable_user(
        &self,
        request: Request<pb::DisableUserRequest>,
    ) -> Reply<pb::DisableUserResponse> {
        let caller = self.caller(&request, Csrf::Required).await?;
        let body = request.into_inner();
        let updated = self
            .identity()
            .set_user_enabled(&caller.context, &body.user_id, body.expected_version, false)
            .await
            .map_err(status)?;
        Ok(Response::new(pb::DisableUserResponse {
            user: Some(user(updated)),
        }))
    }

    async fn enable_user(
        &self,
        request: Request<pb::EnableUserRequest>,
    ) -> Reply<pb::EnableUserResponse> {
        let caller = self.caller(&request, Csrf::Required).await?;
        let body = request.into_inner();
        let updated = self
            .identity()
            .set_user_enabled(&caller.context, &body.user_id, body.expected_version, true)
            .await
            .map_err(status)?;
        Ok(Response::new(pb::EnableUserResponse {
            user: Some(user(updated)),
        }))
    }
}

#[tonic::async_trait]
impl RoleService for Authenticator {
    async fn list_roles(
        &self,
        request: Request<pb::ListRolesRequest>,
    ) -> Reply<pb::ListRolesResponse> {
        let caller = self.caller(&request, Csrf::Required).await?;
        let roles = self
            .identity()
            .list_roles(&caller.context)
            .await
            .map_err(status)?;
        Ok(Response::new(pb::ListRolesResponse {
            roles: roles.into_iter().map(role).collect(),
        }))
    }

    async fn get_role(&self, request: Request<pb::GetRoleRequest>) -> Reply<pb::GetRoleResponse> {
        let caller = self.caller(&request, Csrf::Required).await?;
        let found = self
            .identity()
            .get_role(&caller.context, &request.get_ref().role_id)
            .await
            .map_err(status)?;
        Ok(Response::new(pb::GetRoleResponse {
            role: Some(role(found)),
        }))
    }

    async fn create_role(
        &self,
        request: Request<pb::CreateRoleRequest>,
    ) -> Reply<pb::CreateRoleResponse> {
        let caller = self.caller(&request, Csrf::Required).await?;
        let body = request.into_inner();
        let created = self
            .identity()
            .create_role(
                &caller.context,
                &body.name,
                &body.description,
                &body.permission_codes,
                idempotency_key(&body.idempotency_key),
            )
            .await
            .map_err(status)?;
        Ok(Response::new(pb::CreateRoleResponse {
            role: Some(role(created)),
        }))
    }

    async fn update_role(
        &self,
        request: Request<pb::UpdateRoleRequest>,
    ) -> Reply<pb::UpdateRoleResponse> {
        let caller = self.caller(&request, Csrf::Required).await?;
        let body = request.into_inner();
        let updated = self
            .identity()
            .update_role(
                &caller.context,
                &body.role_id,
                body.expected_version,
                &body.name,
                &body.description,
                &body.permission_codes,
            )
            .await
            .map_err(status)?;
        Ok(Response::new(pb::UpdateRoleResponse {
            role: Some(role(updated)),
        }))
    }

    async fn delete_role(
        &self,
        request: Request<pb::DeleteRoleRequest>,
    ) -> Reply<pb::DeleteRoleResponse> {
        let caller = self.caller(&request, Csrf::Required).await?;
        let body = request.into_inner();
        self.identity()
            .delete_role(&caller.context, &body.role_id, body.expected_version)
            .await
            .map_err(status)?;
        Ok(Response::new(pb::DeleteRoleResponse {}))
    }

    async fn list_role_assignments(
        &self,
        request: Request<pb::ListRoleAssignmentsRequest>,
    ) -> Reply<pb::ListRoleAssignmentsResponse> {
        let caller = self.caller(&request, Csrf::Required).await?;
        let assignments = self
            .identity()
            .list_role_assignments(&caller.context, &request.get_ref().user_id)
            .await
            .map_err(status)?;
        Ok(Response::new(pb::ListRoleAssignmentsResponse {
            assignments: assignments.into_iter().map(assignment).collect(),
        }))
    }

    async fn assign_role(
        &self,
        request: Request<pb::AssignRoleRequest>,
    ) -> Reply<pb::AssignRoleResponse> {
        let caller = self.caller(&request, Csrf::Required).await?;
        let body = request.into_inner();
        let created = self
            .identity()
            .assign_role(
                &caller.context,
                &body.user_id,
                &body.role_id,
                parse_scope(body.scope)?,
                from_timestamp(body.expires_at)?,
            )
            .await
            .map_err(status)?;
        Ok(Response::new(pb::AssignRoleResponse {
            assignment: Some(assignment(created)),
        }))
    }

    async fn remove_role_assignment(
        &self,
        request: Request<pb::RemoveRoleAssignmentRequest>,
    ) -> Reply<pb::RemoveRoleAssignmentResponse> {
        let caller = self.caller(&request, Csrf::Required).await?;
        self.identity()
            .remove_role_assignment(&caller.context, &request.get_ref().assignment_id)
            .await
            .map_err(status)?;
        Ok(Response::new(pb::RemoveRoleAssignmentResponse {}))
    }
}

#[tonic::async_trait]
impl PermissionService for Authenticator {
    async fn list_permissions(
        &self,
        request: Request<pb::ListPermissionsRequest>,
    ) -> Reply<pb::ListPermissionsResponse> {
        let caller = self.caller(&request, Csrf::Required).await?;
        let catalog = self
            .identity()
            .list_permissions(&caller.context)
            .await
            .map_err(status)?;
        Ok(Response::new(pb::ListPermissionsResponse {
            permissions: catalog
                .into_iter()
                .map(|permission| pb::Permission {
                    code: permission.code().to_owned(),
                    description: permission.description().to_owned(),
                })
                .collect(),
        }))
    }

    async fn list_permission_grants(
        &self,
        request: Request<pb::ListPermissionGrantsRequest>,
    ) -> Reply<pb::ListPermissionGrantsResponse> {
        let caller = self.caller(&request, Csrf::Required).await?;
        let grants = self
            .identity()
            .list_permission_grants(&caller.context, &request.get_ref().user_id)
            .await
            .map_err(status)?;
        Ok(Response::new(pb::ListPermissionGrantsResponse {
            grants: grants.into_iter().map(grant).collect(),
        }))
    }

    async fn grant_permission(
        &self,
        request: Request<pb::GrantPermissionRequest>,
    ) -> Reply<pb::GrantPermissionResponse> {
        let caller = self.caller(&request, Csrf::Required).await?;
        let body = request.into_inner();
        let created = self
            .identity()
            .grant_permission(
                &caller.context,
                &body.user_id,
                &body.code,
                parse_scope(body.scope)?,
                from_timestamp(body.expires_at)?,
            )
            .await
            .map_err(status)?;
        Ok(Response::new(pb::GrantPermissionResponse {
            grant: Some(grant(created)),
        }))
    }

    async fn revoke_permission(
        &self,
        request: Request<pb::RevokePermissionRequest>,
    ) -> Reply<pb::RevokePermissionResponse> {
        let caller = self.caller(&request, Csrf::Required).await?;
        self.identity()
            .revoke_permission(&caller.context, &request.get_ref().grant_id)
            .await
            .map_err(status)?;
        Ok(Response::new(pb::RevokePermissionResponse {}))
    }

    async fn get_effective_permissions(
        &self,
        request: Request<pb::GetEffectivePermissionsRequest>,
    ) -> Reply<pb::GetEffectivePermissionsResponse> {
        let caller = self.caller(&request, Csrf::Required).await?;
        let grants = self
            .identity()
            .effective_permissions(&caller.context, &request.get_ref().user_id)
            .await
            .map_err(status)?;
        Ok(Response::new(pb::GetEffectivePermissionsResponse {
            permissions: grants.into_iter().map(effective).collect(),
        }))
    }
}

#[tonic::async_trait]
impl AuditService for Authenticator {
    async fn list_audit_records(
        &self,
        request: Request<pb::ListAuditRecordsRequest>,
    ) -> Reply<pb::ListAuditRecordsResponse> {
        let caller = self.caller(&request, Csrf::Required).await?;
        let body = request.into_inner();
        let page = self
            .identity()
            .list_audit_records(
                &caller.context,
                page_size(body.page_size)?,
                &body.page_token,
                &body.resource_id,
            )
            .await
            .map_err(status)?;
        Ok(Response::new(pb::ListAuditRecordsResponse {
            records: page.items.into_iter().map(audit_record).collect(),
            next_page_token: page.next_page_token.unwrap_or_default(),
        }))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn scopes_round_trip_and_reject_malformed_input() {
        let id = Uuid::now_v7();
        for value in [
            Scope::Global,
            Scope::Branch(id),
            Scope::Warehouse(id),
            Scope::resource("repair.work_order", id).unwrap(),
        ] {
            assert_eq!(parse_scope(Some(scope(&value))).unwrap(), value);
        }
        for invalid in [
            None,
            Some(pb::Scope::default()),
            Some(pb::Scope {
                kind: pb::ScopeKind::Global.into(),
                resource_id: id.to_string(),
                resource_type: String::new(),
            }),
            Some(pb::Scope {
                kind: pb::ScopeKind::Branch.into(),
                resource_id: "not-a-uuid".into(),
                resource_type: String::new(),
            }),
            Some(pb::Scope {
                kind: 99,
                resource_id: String::new(),
                resource_type: String::new(),
            }),
        ] {
            assert!(parse_scope(invalid).is_err());
        }
    }
}
