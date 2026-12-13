use crate::harness::*;

#[sqlx::test(migrations = "../../database/migrations")]
async fn password_reset_links_are_single_use_expire_and_revoke_sessions(
    pool: PgPool,
) -> TestResult {
    let h = harness(pool).await;
    let (alice, alice_context) = h.user("alice.tran").await;
    let address = alice.email.clone();
    h.identity
        .request_password_reset(&anonymous(), "nobody.here", &client())
        .await?;
    let seen = h.mail.count(&address);
    h.identity
        .request_password_reset(&anonymous(), &address, &client())
        .await?;
    let token = h
        .mail
        .next(&address, LinkPurpose::PasswordReset, seen)
        .await;
    let stored: i64 =
        sqlx::query_scalar("SELECT count(*) FROM identity_password_tokens WHERE token_hash = $1")
            .bind(token.digest().as_slice())
            .fetch_one(&h.pool)
            .await?;
    assert_eq!(stored, 1, "only the digest is stored");

    // A policy failure leaves the link usable.
    assert_eq!(
        failure(
            h.identity
                .complete_password_reset(&anonymous(), token.expose(), "short")
                .await
        ),
        ApplicationError::InvalidInput
    );
    let (first_caller, second_caller) = (anonymous(), anonymous());
    let (left, right) = tokio::join!(
        h.identity
            .complete_password_reset(&first_caller, token.expose(), NEW_PASSWORD),
        h.identity
            .complete_password_reset(&second_caller, token.expose(), NEW_PASSWORD),
    );
    assert_eq!(
        [left.is_ok(), right.is_ok()]
            .iter()
            .filter(|ok| **ok)
            .count(),
        1,
        "concurrent redemptions consume the link once"
    );
    assert_eq!(
        failure(
            h.identity
                .complete_password_reset(&anonymous(), token.expose(), NEW_PASSWORD)
                .await
        ),
        ApplicationError::FailedPrecondition
    );
    assert_eq!(
        failure(h.identity.current_user(&alice_context).await),
        ApplicationError::Unauthenticated,
        "a reset signs the account out everywhere"
    );
    assert!(login(&h.identity, "alice.tran", NEW_PASSWORD).await.is_ok());
    assert_eq!(
        failure(
            h.identity
                .activate_account(&anonymous(), token.expose(), NEW_PASSWORD)
                .await
        ),
        ApplicationError::FailedPrecondition,
        "a reset link is not an activation link"
    );

    // Expired links fail like used ones.
    let seen = h.mail.count(&address);
    h.identity
        .request_password_reset(&anonymous(), "alice.tran", &client())
        .await?;
    let expired = h
        .mail
        .next(&address, LinkPurpose::PasswordReset, seen)
        .await;
    sqlx::query(
        "UPDATE identity_password_tokens SET expires_at = created_at + interval '1 millisecond'
         WHERE token_hash = $1",
    )
    .bind(expired.digest().as_slice())
    .execute(&h.pool)
    .await?;
    assert_eq!(
        failure(
            h.identity
                .complete_password_reset(&anonymous(), expired.expose(), PASSWORD)
                .await
        ),
        ApplicationError::FailedPrecondition
    );
    assert_eq!(
        failure(
            h.identity
                .complete_password_reset(&anonymous(), "malformed", PASSWORD)
                .await
        ),
        ApplicationError::FailedPrecondition
    );

    // Requests are throttled per identifier and source (three an hour); the
    // response never reveals whether the account exists.
    let seen = h.mail.count(&address);
    for _ in 0..2 {
        h.identity
            .request_password_reset(&anonymous(), &address, &client())
            .await?;
    }
    h.mail.wait_for(&address, seen + 2).await;
    let before = h.mail.count(&address);
    assert_eq!(
        failure(
            h.identity
                .request_password_reset(&anonymous(), &address, &client())
                .await
        ),
        ApplicationError::ResourceExhausted
    );
    // Every reset task has finished, so no mail can still arrive (D14).
    h.identity.background_idle().await;
    assert_eq!(h.mail.count(&address), before);
    assert!(h.audit_count("identity.password_reset.completed").await == 1);
    Ok(())
}

#[sqlx::test(migrations = "../../database/migrations")]
async fn earlier_reset_links_stay_valid_until_one_is_redeemed(pool: PgPool) -> TestResult {
    let h = harness(pool).await;
    let (alice, _) = h.user("alice.tran").await;
    let address = alice.email.clone();
    let reset = |from: &'static str| {
        let (identity, address) = (&h.identity, &address);
        async move {
            identity
                .request_password_reset(
                    &anonymous(),
                    address,
                    &ClientInfo {
                        user_agent: "identity-tests".into(),
                        address: Some(from.parse().unwrap()),
                    },
                )
                .await
        }
    };
    let seen = h.mail.count(&address);
    reset("192.0.2.10").await?;
    let first = h
        .mail
        .next(&address, LinkPurpose::PasswordReset, seen)
        .await;
    // Anyone can ask for another link; it must not cancel the one already sent.
    reset("203.0.113.9").await?;
    let second = h
        .mail
        .next(&address, LinkPurpose::PasswordReset, seen + 1)
        .await;
    assert_ne!(first.expose(), second.expose());
    h.identity
        .complete_password_reset(&anonymous(), first.expose(), NEW_PASSWORD)
        .await?;
    assert_eq!(
        failure(
            h.identity
                .complete_password_reset(&anonymous(), second.expose(), PASSWORD)
                .await
        ),
        ApplicationError::FailedPrecondition,
        "redeeming one link retires the others"
    );
    assert!(login(&h.identity, "alice.tran", NEW_PASSWORD).await.is_ok());

    // One source exhausts only its own allowance for the account...
    for _ in 0..2 {
        reset("203.0.113.9").await?;
    }
    assert_eq!(
        failure(reset("203.0.113.9").await),
        ApplicationError::ResourceExhausted
    );
    reset("192.0.2.10").await?;
    // ...under an account-wide ceiling of ten an hour.
    for from in [
        "198.51.100.1",
        "198.51.100.2",
        "198.51.100.3",
        "198.51.100.4",
        "198.51.100.5",
    ] {
        reset(from).await?;
    }
    assert_eq!(
        failure(reset("198.51.100.6").await),
        ApplicationError::ResourceExhausted
    );
    // Activation plus ten reset links; nothing more is sent.
    h.mail.wait_for(&address, seen + 10).await;
    h.identity.background_idle().await;
    assert_eq!(h.mail.count(&address), seen + 10);
    Ok(())
}
