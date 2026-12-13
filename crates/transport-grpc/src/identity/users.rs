//! User administration.

use super::*;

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
                non_empty(&body.idempotency_key),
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
