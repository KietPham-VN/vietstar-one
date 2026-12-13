//! The permission catalog, direct grants and effective permissions.

use super::*;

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
