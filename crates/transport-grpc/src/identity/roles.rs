//! Roles and role assignments.

use super::*;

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
                non_empty(&body.idempotency_key),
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
