//! gRPC services for identity and access management. Handlers only translate
//! between protobuf and the identity module; authorization happens inside the
//! module's commands and queries.

pub mod v1 {
    tonic::include_proto!("vietstar.identity.v1");
}

mod audit;
mod auth;
mod permissions;
mod roles;
mod sessions;
mod users;

use crate::{
    convert::{Reply, duration, from_timestamp, invalid, non_empty, page_size, status, timestamp},
    identity::v1::{
        self as pb, audit_service_server::AuditService, auth_service_server::AuthService,
        permission_service_server::PermissionService, role_service_server::RoleService,
        session_service_server::SessionService, user_service_server::UserService,
    },
    web_security::{Authenticator, Csrf, Transport, no_store, set_cookie},
};
use chrono::{DateTime, Utc};
use tonic::{Request, Response, Status};
use uuid::Uuid;
use vietstar_application::ApplicationError;
use vietstar_identity::{
    AssignmentView, AuditView, GrantView, LoginInput, NewUser, RoleView, UserFilter, UserStatus,
    UserView,
    domain::Scope,
    policy::{EffectiveGrant, GrantSource},
    session::{NewSession, SessionKind},
};

fn user(view: UserView) -> pb::User {
    let status = match view.status {
        UserStatus::PendingActivation => pb::UserStatus::PendingActivation,
        UserStatus::Active => pb::UserStatus::Active,
        UserStatus::Disabled => pb::UserStatus::Disabled,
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
