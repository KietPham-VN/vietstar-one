use crate::harness::*;

#[sqlx::test(migrations = "../../database/migrations")]
async fn login_is_generic_throttled_and_never_locks_out_permanently(pool: PgPool) -> TestResult {
    let h = harness(pool).await;
    let (alice, _) = h.user("alice.tran").await;
    h.pending("pending.user").await;
    let (bob, _) = h.user("bob.le").await;
    let current = h.identity.get_user(&h.admin, &bob.id.to_string()).await?;
    h.identity
        .set_user_enabled(&h.admin, &bob.id.to_string(), current.version, false)
        .await?;
    for (who, password) in [
        ("nobody.here", PASSWORD),
        ("alice.tran", "wrong password entirely"),
        ("pending.user", PASSWORD),
        ("bob.le", PASSWORD),
        ("not a valid identifier!", PASSWORD),
        ("alice.tran", ""),
    ] {
        assert_eq!(
            failure(login(&h.identity, who, password).await),
            ApplicationError::Unauthenticated,
            "{who}"
        );
    }
    // Email is accepted as an identifier, case-insensitively.
    assert!(
        login(&h.identity, "ALICE.TRAN@example.vn", PASSWORD)
            .await
            .is_ok()
    );

    for _ in 0..5 {
        let _ = login(&h.identity, "alice.tran", "wrong password entirely").await;
    }
    assert_eq!(
        failure(login(&h.identity, "alice.tran", PASSWORD).await),
        ApplicationError::ResourceExhausted,
        "the correct password is refused while the account bucket is blocked"
    );
    // Blocks are temporary and never change account status.
    sqlx::query(
        "UPDATE identity_auth_throttle
         SET blocked_until = now() - interval '1 second', window_started_at = now() - interval '1 hour'",
    )
    .execute(&h.pool)
    .await?;
    assert!(login(&h.identity, "alice.tran", PASSWORD).await.is_ok());
    assert_eq!(
        h.identity
            .get_user(&h.admin, &alice.id.to_string())
            .await?
            .status,
        UserStatus::Active
    );

    assert!(eventually(async || h.audit_count("identity.login.failed").await >= 6).await);
    let leaked: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM identity_users
         WHERE password_hash IS NULL OR password_hash NOT LIKE '$argon2id$v=19$m=19456,t=2,p=1$%'",
    )
    .fetch_one(&h.pool)
    .await?;
    assert_eq!(
        leaked, 1,
        "only the never-activated account lacks an Argon2id hash"
    );
    Ok(())
}

#[sqlx::test(migrations = "../../database/migrations")]
async fn outdated_hash_parameters_are_upgraded_on_login(pool: PgPool) -> TestResult {
    let h = harness(pool).await;
    let stronger = Identity::new(
        h.pool.clone(),
        hasher(3),
        IdentityConfig::default(),
        h.mail.clone(),
        Arc::new(GlobalScopeOnly),
    )?;
    login(&stronger, ADMIN, ADMIN_PASSWORD).await?;
    let stored: String =
        sqlx::query_scalar("SELECT password_hash FROM identity_users WHERE username = $1")
            .bind(ADMIN)
            .fetch_one(&h.pool)
            .await?;
    assert!(
        stored.starts_with("$argon2id$v=19$m=19456,t=3,p=1$"),
        "{stored}"
    );
    assert!(login(&h.identity, ADMIN, ADMIN_PASSWORD).await.is_ok());
    Ok(())
}

#[sqlx::test(migrations = "../../database/migrations")]
async fn concurrent_guesses_cannot_overrun_the_throttle(pool: PgPool) -> TestResult {
    let h = harness(pool).await;
    h.user("kim.dang").await;
    let attempts = (0..12).map(|_| login(&h.identity, "kim.dang", "wrong password entirely"));
    let results = futures_join_all(attempts).await;
    let verified = results
        .iter()
        .filter(|result| matches!(result, Err(ApplicationError::Unauthenticated)))
        .count();
    assert_eq!(
        verified, 5,
        "a burst gets exactly the window's attempts: {results:?}"
    );
    assert_eq!(
        failure(login(&h.identity, "kim.dang", PASSWORD).await),
        ApplicationError::ResourceExhausted
    );

    // Another source still gets its own attempts at the account; the account
    // as a whole is blocked only at a much higher rate.
    let elsewhere = ClientInfo {
        user_agent: "identity-tests".into(),
        address: Some("198.51.100.7".parse().unwrap()),
    };
    let outcome = h
        .identity
        .login(
            &anonymous(),
            LoginInput {
                identifier: "kim.dang",
                password: PASSWORD,
                kind: SessionKind::Browser,
                client: &elsewhere,
                replaces: None,
            },
        )
        .await;
    assert!(outcome.is_ok());
    Ok(())
}

async fn futures_join_all<F: std::future::Future>(
    futures: impl Iterator<Item = F>,
) -> Vec<F::Output> {
    let handles: Vec<_> = futures.collect();
    let mut outputs = Vec::with_capacity(handles.len());
    // Polls every attempt concurrently on this task.
    let mut pinned: Vec<_> = handles.into_iter().map(Box::pin).collect();
    let mut done: Vec<Option<F::Output>> = (0..pinned.len()).map(|_| None).collect();
    std::future::poll_fn(|cx| {
        let mut pending = false;
        for (future, slot) in pinned.iter_mut().zip(done.iter_mut()) {
            if slot.is_none() {
                match future.as_mut().poll(cx) {
                    std::task::Poll::Ready(output) => *slot = Some(output),
                    std::task::Poll::Pending => pending = true,
                }
            }
        }
        if pending {
            std::task::Poll::Pending
        } else {
            std::task::Poll::Ready(())
        }
    })
    .await;
    outputs.extend(done.into_iter().map(Option::unwrap));
    outputs
}

async fn login_from(
    identity: &Identity,
    who: &str,
    password: &str,
    address: &str,
) -> Result<LoginOutcome, ApplicationError> {
    identity
        .login(
            &anonymous(),
            LoginInput {
                identifier: who,
                password,
                kind: SessionKind::Browser,
                client: &ClientInfo {
                    user_agent: "identity-tests".into(),
                    address: Some(address.parse().unwrap()),
                },
                replaces: None,
            },
        )
        .await
}

#[sqlx::test(migrations = "../../database/migrations")]
async fn ipv6_clients_are_throttled_per_64_bit_prefix(pool: PgPool) -> TestResult {
    let h = harness(pool).await;
    h.user("quan.ngo").await;
    // A host rotating through its /64 is still one source.
    for host in 1..=5 {
        assert_eq!(
            failure(
                login_from(
                    &h.identity,
                    "quan.ngo",
                    "wrong password entirely",
                    &format!("2001:db8:1:2::{host:x}"),
                )
                .await
            ),
            ApplicationError::Unauthenticated
        );
    }
    assert_eq!(
        failure(login_from(&h.identity, "quan.ngo", PASSWORD, "2001:db8:1:2:ffff::1").await),
        ApplicationError::ResourceExhausted
    );
    // Another /64 is another source.
    assert!(
        login_from(&h.identity, "quan.ngo", PASSWORD, "2001:db8:1:3::1")
            .await
            .is_ok()
    );
    Ok(())
}

#[sqlx::test(migrations = "../../database/migrations")]
async fn username_and_email_share_one_account_limit(pool: PgPool) -> TestResult {
    let h = harness(pool).await;
    let (pat, _) = h.user("pat.mai").await;
    // Twenty failures by username, each from its own source, fill the
    // account-wide allowance without tripping any per-source bucket.
    for source in 0..20 {
        assert_eq!(
            failure(
                login_from(
                    &h.identity,
                    "pat.mai",
                    "wrong password entirely",
                    &format!("198.51.100.{source}"),
                )
                .await
            ),
            ApplicationError::Unauthenticated
        );
    }
    // Switching to the email address does not open a fresh allowance.
    assert_eq!(
        failure(
            login_from(
                &h.identity,
                &pat.email,
                "wrong password entirely",
                "203.0.113.50"
            )
            .await
        ),
        ApplicationError::ResourceExhausted
    );
    assert_eq!(
        failure(login_from(&h.identity, &pat.email, PASSWORD, "203.0.113.51").await),
        ApplicationError::ResourceExhausted
    );
    Ok(())
}

#[sqlx::test(migrations = "../../database/migrations")]
async fn throttle_cleanup_failures_do_not_undo_committed_successes(pool: PgPool) -> TestResult {
    let h = harness(pool).await;
    h.user("olga.ly").await;
    // Make every throttle cleanup (a DELETE) fail after the work has committed.
    sqlx::query(
        "CREATE FUNCTION refuse_throttle_cleanup() RETURNS trigger LANGUAGE plpgsql AS $$
         BEGIN RAISE EXCEPTION 'throttle cleanup unavailable'; END $$",
    )
    .execute(&h.pool)
    .await?;
    sqlx::query(
        "CREATE TRIGGER refuse_throttle_cleanup BEFORE DELETE ON identity_auth_throttle
         FOR EACH ROW EXECUTE FUNCTION refuse_throttle_cleanup()",
    )
    .execute(&h.pool)
    .await?;
    let context = login(&h.identity, "olga.ly", PASSWORD).await?;
    assert!(h.identity.current_user(&context).await.is_ok());
    let session = h
        .identity
        .change_password(&context, PASSWORD, NEW_PASSWORD, &client())
        .await?;
    assert!(!session.token.expose().is_empty());
    assert!(login(&h.identity, "olga.ly", NEW_PASSWORD).await.is_ok());
    let kept: i64 = sqlx::query_scalar("SELECT count(*) FROM identity_auth_throttle")
        .fetch_one(&h.pool)
        .await?;
    assert!(kept > 0, "the buckets were left to expire on their own");
    Ok(())
}
