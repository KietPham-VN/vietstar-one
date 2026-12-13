use crate::harness::*;

#[sqlx::test(migrations = "../../database/migrations")]
async fn sessions_expire_rotate_and_revoke(pool: PgPool) -> TestResult {
    let h = harness(pool).await;
    let (alice, _) = h.user("alice.tran").await;
    let config = *h.identity.session_config();
    let first = login_outcome(&h.identity, "alice.tran", PASSWORD).await?;
    let second = login_outcome(&h.identity, "alice.tran", PASSWORD).await?;
    let authenticate = |token: SecretToken, kind| {
        let pool = h.pool.clone();
        async move { session::authenticate(&pool, &config, &token, kind).await }
    };
    assert!(
        authenticate(first.session.token.clone(), SessionKind::Browser)
            .await?
            .is_some()
    );
    assert!(
        authenticate(first.session.token.clone(), SessionKind::Native)
            .await?
            .is_none(),
        "a browser session is not a bearer token"
    );
    let stored: Vec<u8> =
        sqlx::query_scalar("SELECT token_hash FROM identity_sessions WHERE id = $1")
            .bind(first.session.id.as_uuid())
            .fetch_one(&h.pool)
            .await?;
    assert_eq!(stored, first.session.token.digest().to_vec());
    assert_ne!(stored, first.session.token.expose().as_bytes());

    // Idle and absolute expiry.
    sqlx::query(
        "UPDATE identity_sessions SET idle_expires_at = created_at + interval '1 millisecond' WHERE id = $1",
    )
    .bind(first.session.id.as_uuid())
    .execute(&h.pool)
    .await?;
    assert!(
        authenticate(first.session.token.clone(), SessionKind::Browser)
            .await?
            .is_none()
    );
    let third = login_outcome(&h.identity, "alice.tran", PASSWORD).await?;
    sqlx::query(
        "UPDATE identity_sessions
         SET absolute_expires_at = created_at + interval '1 millisecond',
             idle_expires_at = created_at + interval '1 millisecond'
         WHERE id = $1",
    )
    .bind(third.session.id.as_uuid())
    .execute(&h.pool)
    .await?;
    assert!(
        authenticate(third.session.token.clone(), SessionKind::Browser)
            .await?
            .is_none()
    );

    // Users revoke their own sessions only.
    let alice_context = principal(&second);
    let other = login_outcome(&h.identity, "alice.tran", PASSWORD).await?;
    h.identity
        .revoke_own_session(&alice_context, &other.session.id.to_string())
        .await?;
    assert!(
        authenticate(other.session.token.clone(), SessionKind::Browser)
            .await?
            .is_none()
    );
    let admin_session = h.admin.session_id.unwrap().to_string();
    assert_eq!(
        failure(
            h.identity
                .revoke_own_session(&alice_context, &admin_session)
                .await
        ),
        ApplicationError::NotFound
    );

    // Changing the password ends every session and returns a fresh one.
    let parallel = login_outcome(&h.identity, "alice.tran", PASSWORD).await?;
    assert_eq!(
        failure(
            h.identity
                .change_password(&alice_context, "not my password", NEW_PASSWORD, &client())
                .await
        ),
        ApplicationError::PermissionDenied
    );
    let rotated = h
        .identity
        .change_password(&alice_context, PASSWORD, NEW_PASSWORD, &client())
        .await?;
    assert!(
        authenticate(second.session.token.clone(), SessionKind::Browser)
            .await?
            .is_none()
    );
    assert!(
        authenticate(parallel.session.token.clone(), SessionKind::Browser)
            .await?
            .is_none()
    );
    assert!(
        authenticate(rotated.token.clone(), SessionKind::Browser)
            .await?
            .is_some()
    );
    assert_eq!(
        failure(h.identity.current_user(&alice_context).await),
        ApplicationError::Unauthenticated
    );

    // Disabling an account revokes its sessions in the same transaction.
    let current = h.identity.get_user(&h.admin, &alice.id.to_string()).await?;
    h.identity
        .set_user_enabled(&h.admin, &alice.id.to_string(), current.version, false)
        .await?;
    assert!(
        authenticate(rotated.token.clone(), SessionKind::Browser)
            .await?
            .is_none()
    );
    let reasons: Vec<String> = sqlx::query_scalar(
        "SELECT DISTINCT revoked_reason FROM identity_sessions
         WHERE user_id = $1 AND revoked_reason IS NOT NULL ORDER BY 1",
    )
    .bind(alice.id)
    .fetch_all(&h.pool)
    .await?;
    assert_eq!(
        reasons,
        ["account_disabled", "password_changed", "revoked_by_user"]
    );

    // Logging out everywhere.
    let admin_two = login_outcome(&h.identity, ADMIN, ADMIN_PASSWORD).await?;
    let revoked = h.identity.logout_all(&h.admin).await?;
    assert!(revoked >= 2);
    assert!(
        authenticate(admin_two.session.token.clone(), SessionKind::Browser)
            .await?
            .is_none()
    );
    Ok(())
}
