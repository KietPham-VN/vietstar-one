use crate::harness::*;

#[sqlx::test(migrations = "../../database/migrations")]
async fn bootstrap_is_idempotent_concurrency_safe_and_recoverable(pool: PgPool) -> TestResult {
    let hasher = hasher(2);
    let account = |name: &'static str| AdminAccount {
        username: name,
        email: "first@example.vn",
        display_name: "First Admin",
    };
    let context = anonymous();
    assert!(matches!(
        maintenance::bootstrap_admin(
            &pool,
            &hasher,
            &context,
            account("first.admin"),
            "password1234"
        )
        .await,
        Err(maintenance::BootstrapError::Password(_))
    ));
    let (left, right) = tokio::join!(
        maintenance::bootstrap_admin(
            &pool,
            &hasher,
            &context,
            account("first.admin"),
            ADMIN_PASSWORD
        ),
        maintenance::bootstrap_admin(
            &pool,
            &hasher,
            &context,
            account("first.admin"),
            ADMIN_PASSWORD
        ),
    );
    let created = [left?, right?]
        .iter()
        .filter(|outcome| matches!(outcome, BootstrapOutcome::Created(_)))
        .count();
    assert_eq!(
        created, 1,
        "concurrent bootstraps must create exactly one administrator"
    );
    assert_eq!(
        maintenance::bootstrap_admin(
            &pool,
            &hasher,
            &context,
            account("other.admin"),
            ADMIN_PASSWORD
        )
        .await?,
        BootstrapOutcome::AlreadyBootstrapped
    );
    assert_eq!(maintenance::active_administrators(&pool).await?, 1);
    let users: i64 = sqlx::query_scalar("SELECT count(*) FROM identity_users")
        .fetch_one(&pool)
        .await?;
    assert_eq!(users, 1);
    let audited: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM audit_records WHERE action = 'identity.admin.bootstrapped'",
    )
    .fetch_one(&pool)
    .await?;
    assert_eq!(audited, 1);

    // Break-glass recovery re-enables the account with a new password.
    sqlx::query("UPDATE identity_users SET status = 'disabled'")
        .execute(&pool)
        .await?;
    maintenance::recover_admin(&pool, &hasher, &context, "first.admin", NEW_PASSWORD).await?;
    let identity = Identity::new(
        pool.clone(),
        hasher,
        IdentityConfig::default(),
        Arc::new(Mailbox::default()),
        Arc::new(GlobalScopeOnly),
    )?;
    assert!(login(&identity, "first.admin", NEW_PASSWORD).await.is_ok());
    assert_eq!(
        failure(login(&identity, "first.admin", ADMIN_PASSWORD).await),
        ApplicationError::Unauthenticated
    );
    Ok(())
}

#[sqlx::test(migrations = "../../database/migrations")]
async fn catalog_sync_is_idempotent_and_unknown_codes_never_authorize(pool: PgPool) -> TestResult {
    let h = harness(pool).await;
    let again = maintenance::sync_permissions(&h.pool, &anonymous()).await?;
    assert_eq!((again.upserted, again.deprecated), (0, 0));
    let (carol, carol_context) = h.user("carol.nguyen").await;
    // A code that exists only in the database, e.g. left over from an old release.
    sqlx::query(
        "INSERT INTO identity_permissions (code, description, created_at)
         VALUES ('identity.users.everything', 'legacy', now())",
    )
    .execute(&h.pool)
    .await?;
    sqlx::query(
        "INSERT INTO identity_permission_grants (id, user_id, permission_code, scope_kind, granted_at)
         VALUES ($1, $2, 'identity.users.everything', 'global', now())",
    )
    .bind(Uuid::now_v7())
    .bind(carol.id)
    .execute(&h.pool)
    .await?;
    assert!(
        h.identity
            .current_user(&carol_context)
            .await?
            .grants
            .is_empty()
    );
    assert_eq!(
        failure(h.list_users(&carol_context).await),
        ApplicationError::PermissionDenied
    );
    let report = maintenance::sync_permissions(&h.pool, &anonymous()).await?;
    assert_eq!(report.deprecated, 1);

    // Deprecating a catalog code stops it authorizing at once.
    h.grant(&carol, Permission::UsersRead).await;
    let readers = h
        .role("Readers", &[Permission::UsersRead, Permission::RolesRead])
        .await;
    assert!(h.list_users(&carol_context).await.is_ok());
    sqlx::query(
        "UPDATE identity_permissions SET deprecated_at = now() WHERE code = 'identity.users.read'",
    )
    .execute(&h.pool)
    .await?;
    assert_eq!(
        failure(h.list_users(&carol_context).await),
        ApplicationError::PermissionDenied
    );
    // When the catalog defines it again it returns without its old holders:
    // direct grants are revoked (kept for history) and custom roles lose it.
    let report = maintenance::sync_permissions(&h.pool, &anonymous()).await?;
    assert_eq!(report.revived, 1);
    assert_eq!(
        failure(h.list_users(&carol_context).await),
        ApplicationError::PermissionDenied,
        "a returning code never silently restores old grants"
    );
    let revoked: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM identity_permission_grants
         WHERE user_id = $1 AND permission_code = 'identity.users.read' AND revoked_at IS NOT NULL",
    )
    .bind(carol.id)
    .fetch_one(&h.pool)
    .await?;
    assert_eq!(revoked, 1);
    let role = h.identity.get_role(&h.admin, &readers.to_string()).await?;
    assert_eq!(
        role.permission_codes,
        vec!["identity.roles.read".to_owned()]
    );
    assert_eq!(role.version, 2, "the role's version records the change");
    // Administrators hold it again, and it can be granted afresh.
    assert!(h.list_users(&h.admin).await.is_ok());
    h.grant(&carol, Permission::UsersRead).await;
    assert!(h.list_users(&carol_context).await.is_ok());
    assert_eq!(
        maintenance::sync_permissions(&h.pool, &anonymous())
            .await?
            .revived,
        0
    );

    // Client-supplied unknown codes are rejected, never stored.
    assert_eq!(
        failure(
            h.identity
                .create_role(&h.admin, "Wildcard", "", &["identity.*".to_owned()], None)
                .await
        ),
        ApplicationError::InvalidInput
    );
    Ok(())
}
