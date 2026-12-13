//! Login, logout, password and activation flows.

use super::*;

impl Authenticator {
    fn session_cookie(&self, session: &NewSession) -> String {
        let remaining = (session.absolute_expires_at - Utc::now())
            .to_std()
            .unwrap_or_default();
        self.web().session_cookie(&session.token, remaining)
    }

    /// The calling session's lifetime, relative to now.
    fn session_lifetime(&self, absolute_expires_at: DateTime<Utc>) -> pb::SessionLifetime {
        let remaining = (absolute_expires_at - Utc::now())
            .to_std()
            .unwrap_or_default();
        pb::SessionLifetime {
            idle_timeout: Some(duration(self.identity().session_config().idle_timeout)),
            absolute_remaining: Some(duration(remaining)),
        }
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
            session: Some(self.session_lifetime(caller.session_expires_at)),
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
