//! Signing out and revoking one's own sessions.

use super::*;

impl Identity {
    /// Revokes the caller's current session.
    pub async fn logout(&self, context: &ExecutionContext) -> Result<(), ApplicationError> {
        self.execute(context, Logout { all: false })
            .await
            .map(|_| ())
    }

    /// Revokes every session of the caller, including the current one.
    pub async fn logout_all(&self, context: &ExecutionContext) -> Result<u64, ApplicationError> {
        self.execute(context, Logout { all: true }).await
    }

    /// Revokes one of the caller's own sessions.
    pub async fn revoke_own_session(
        &self,
        context: &ExecutionContext,
        session_id: &str,
    ) -> Result<(), ApplicationError> {
        let session_id = Uuid::try_parse(session_id).map_err(|_| ApplicationError::InvalidInput)?;
        self.execute(context, RevokeOwnSession { session_id }).await
    }
}

pub(crate) struct Logout {
    all: bool,
}

impl Command for Logout {
    type Output = u64;
    const NAME: &'static str = "identity.logout";

    fn validate(&self) -> Result<(), ApplicationError> {
        Ok(())
    }
}

impl<'t> CommandHandler<Logout, Tx<'t>> for Handlers<'_> {
    async fn authorize(
        &self,
        _: &Logout,
        context: &ExecutionContext,
        tx: &mut Tx<'t>,
    ) -> Result<(), ApplicationError> {
        verify_principal(tx.as_mut(), Principal::from_context(context)?, Lock::Shared).await
    }

    async fn handle(
        &self,
        command: Logout,
        context: &ExecutionContext,
        tx: &mut Tx<'t>,
        _: &mut PendingEvents,
    ) -> Result<u64, ApplicationError> {
        let principal = Principal::from_context(context)?;
        let revoked = if command.all {
            session::revoke_all(
                tx.as_mut(),
                principal.user_id,
                None,
                RevocationReason::LogoutAll,
            )
            .await?
        } else {
            u64::from(
                session::revoke_one(
                    tx.as_mut(),
                    principal.session_id,
                    principal.user_id,
                    RevocationReason::Logout,
                )
                .await?,
            )
        };
        let (action, resource_type, resource) = if command.all {
            (
                "identity.sessions.logged_out_all",
                "identity.user",
                principal.user_id.as_uuid(),
            )
        } else {
            (
                "identity.session.logged_out",
                "identity.session",
                principal.session_id.as_uuid(),
            )
        };
        audit(
            tx,
            context,
            actor_id(context),
            action,
            resource_type,
            resource,
        )
        .await?;
        Ok(revoked)
    }
}

pub(crate) struct RevokeOwnSession {
    session_id: Uuid,
}

impl Command for RevokeOwnSession {
    type Output = ();
    const NAME: &'static str = "identity.session.revoke_own";

    fn validate(&self) -> Result<(), ApplicationError> {
        Ok(())
    }
}

impl<'t> CommandHandler<RevokeOwnSession, Tx<'t>> for Handlers<'_> {
    async fn authorize(
        &self,
        _: &RevokeOwnSession,
        context: &ExecutionContext,
        tx: &mut Tx<'t>,
    ) -> Result<(), ApplicationError> {
        verify_principal(tx.as_mut(), Principal::from_context(context)?, Lock::Shared).await
    }

    async fn handle(
        &self,
        command: RevokeOwnSession,
        context: &ExecutionContext,
        tx: &mut Tx<'t>,
        _: &mut PendingEvents,
    ) -> Result<(), ApplicationError> {
        let principal = Principal::from_context(context)?;
        let session = vietstar_shared_kernel::SessionId::try_from(command.session_id)
            .map_err(|_| ApplicationError::NotFound)?;
        // Another user's session ID is indistinguishable from an unknown one.
        if !session::revoke_one(
            tx.as_mut(),
            session,
            principal.user_id,
            RevocationReason::RevokedByUser,
        )
        .await?
        {
            return Err(ApplicationError::NotFound);
        }
        audit(
            tx,
            context,
            actor_id(context),
            "identity.session.revoked",
            "identity.session",
            command.session_id,
        )
        .await
    }
}
