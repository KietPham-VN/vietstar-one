//! Listing and revoking sessions.

use super::*;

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
                kind: match session.kind {
                    SessionKind::Native => pb::SessionKind::Native,
                    SessionKind::Browser => pb::SessionKind::Browser,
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
