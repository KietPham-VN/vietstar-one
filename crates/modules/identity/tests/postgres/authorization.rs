use crate::harness::*;

#[sqlx::test(migrations = "../../database/migrations")]
async fn temporary_authority_cannot_be_made_permanent_or_self_conferred(
    pool: PgPool,
) -> TestResult {
    let h = harness(pool).await;
    let (lena, lena_context) = h.user("lena.ha").await;
    let (mai, _) = h.user("mai.lam").await;
    let in_a_day = chrono::Utc::now() + chrono::Duration::days(1);
    for permission in [
        Permission::PermissionsGrant,
        Permission::UsersRead,
        Permission::RolesCreate,
    ] {
        h.identity
            .grant_permission(
                &h.admin,
                &lena.id.to_string(),
                permission.code(),
                Scope::Global,
                Some(in_a_day),
            )
            .await?;
    }
    let mai_id = mai.id.to_string();
    let grant = |expires| {
        h.identity.grant_permission(
            &lena_context,
            &mai_id,
            Permission::UsersRead.code(),
            Scope::Global,
            expires,
        )
    };
    assert_eq!(
        failure(grant(None).await),
        ApplicationError::PermissionDenied
    );
    assert_eq!(
        failure(grant(Some(in_a_day + chrono::Duration::hours(1))).await),
        ApplicationError::PermissionDenied
    );
    assert!(
        grant(Some(in_a_day - chrono::Duration::hours(1)))
            .await
            .is_ok()
    );
    // Roles never expire, so temporary holders cannot build one.
    assert_eq!(
        failure(
            h.identity
                .create_role(
                    &lena_context,
                    "Keepers",
                    "",
                    &[Permission::UsersRead.code().into()],
                    None
                )
                .await
        ),
        ApplicationError::PermissionDenied
    );
    // Nobody confers access on themselves, administrators included.
    assert_eq!(
        failure(
            h.identity
                .grant_permission(
                    &h.admin,
                    &h.admin_id.to_string(),
                    Permission::AuditRead.code(),
                    Scope::Global,
                    None
                )
                .await
        ),
        ApplicationError::PermissionDenied
    );
    // A temporary holder does not dominate a permanent one.
    let (nam, _) = h.user("nam.ta").await;
    h.grant(&nam, Permission::UsersRead).await;
    h.identity
        .grant_permission(
            &h.admin,
            &lena.id.to_string(),
            Permission::UsersUpdate.code(),
            Scope::Global,
            None,
        )
        .await?;
    let nam_view = h.identity.get_user(&h.admin, &nam.id.to_string()).await?;
    assert_eq!(
        failure(
            h.identity
                .update_user(
                    &lena_context,
                    &nam.id.to_string(),
                    nam_view.version,
                    "nam.ta@example.vn",
                    "Nam"
                )
                .await
        ),
        ApplicationError::PermissionDenied
    );

    // Access that lapsed can be conferred again.
    sqlx::query(
        "UPDATE identity_permission_grants SET expires_at = granted_at + interval '1 millisecond'
         WHERE user_id = $1",
    )
    .bind(mai.id)
    .execute(&h.pool)
    .await?;
    assert!(h.grant(&mai, Permission::UsersRead).await != Uuid::nil());
    Ok(())
}

#[sqlx::test(migrations = "../../database/migrations")]
async fn authorization_defaults_to_deny_and_unions_live_grants(pool: PgPool) -> TestResult {
    let h = harness(pool).await;
    let (carol, carol_context) = h.user("carol.nguyen").await;
    assert_eq!(
        failure(h.list_users(&carol_context).await),
        ApplicationError::PermissionDenied
    );
    assert_eq!(
        failure(h.identity.list_roles(&carol_context).await),
        ApplicationError::PermissionDenied
    );
    assert!(
        h.identity
            .effective_permissions(&carol_context, &carol.id.to_string())
            .await?
            .is_empty(),
        "anyone may read their own permissions"
    );
    assert_eq!(
        failure(
            h.identity
                .effective_permissions(&carol_context, &h.admin_id.to_string())
                .await
        ),
        ApplicationError::PermissionDenied
    );

    let readers = h.role("User readers", &[Permission::UsersRead]).await;
    let role_readers = h.role("Role readers", &[Permission::RolesRead]).await;
    let first = h.assign(&carol, readers).await;
    h.assign(&carol, role_readers).await;
    assert!(h.list_users(&carol_context).await.is_ok());
    assert!(h.identity.list_roles(&carol_context).await.is_ok());
    let codes: Vec<_> = h
        .identity
        .current_user(&carol_context)
        .await?
        .grants
        .into_iter()
        .map(|grant| grant.permission)
        .collect();
    assert_eq!(codes, [Permission::RolesRead, Permission::UsersRead]);

    let direct = h.grant(&carol, Permission::AuditRead).await;
    assert!(
        h.identity
            .list_audit_records(&carol_context, 10, "", "")
            .await
            .is_ok()
    );
    h.identity
        .revoke_permission(&h.admin, &direct.to_string())
        .await?;
    assert_eq!(
        failure(
            h.identity
                .list_audit_records(&carol_context, 10, "", "")
                .await
        ),
        ApplicationError::PermissionDenied,
        "revocation applies to the next request"
    );
    h.identity
        .remove_role_assignment(&h.admin, &first.to_string())
        .await?;
    assert_eq!(
        failure(h.list_users(&carol_context).await),
        ApplicationError::PermissionDenied
    );

    // Expired grants stop authorizing.
    h.identity
        .grant_permission(
            &h.admin,
            &carol.id.to_string(),
            Permission::UsersRead.code(),
            Scope::Global,
            Some(chrono::Utc::now() + chrono::Duration::hours(1)),
        )
        .await?;
    assert!(h.list_users(&carol_context).await.is_ok());
    sqlx::query(
        "UPDATE identity_permission_grants SET expires_at = granted_at + interval '1 millisecond'
         WHERE user_id = $1",
    )
    .bind(carol.id)
    .execute(&h.pool)
    .await?;
    assert_eq!(
        failure(h.list_users(&carol_context).await),
        ApplicationError::PermissionDenied
    );
    assert_eq!(
        failure(
            h.identity
                .grant_permission(
                    &h.admin,
                    &carol.id.to_string(),
                    Permission::UsersRead.code(),
                    Scope::Global,
                    Some(chrono::Utc::now() - chrono::Duration::hours(1)),
                )
                .await
        ),
        ApplicationError::InvalidInput
    );
    Ok(())
}

#[sqlx::test(migrations = "../../database/migrations")]
async fn idempotent_replay_revalidates_authorization(pool: PgPool) -> TestResult {
    let h = harness(pool).await;
    let (grace, grace_context) = h.user("grace.bui").await;
    let creators = h.role("Creators", &[Permission::UsersCreate]).await;
    let assignment = h.assign(&grace, creators).await;
    let input = || NewUser {
        username: "henry.ly",
        email: "henry.ly@example.vn",
        display_name: "Henry",
    };
    let first = h
        .identity
        .create_user(&grace_context, input(), Some("create-henry-1"))
        .await?;
    let replay = h
        .identity
        .create_user(&grace_context, input(), Some("create-henry-1"))
        .await?;
    assert_eq!(first, replay);
    assert_eq!(
        h.mail.count("henry.ly@example.vn"),
        1,
        "a replay sends no second email"
    );
    assert_eq!(
        failure(
            h.identity
                .create_user(
                    &grace_context,
                    NewUser {
                        username: "henry.ly2",
                        ..input()
                    },
                    Some("create-henry-1")
                )
                .await
        ),
        ApplicationError::Conflict
    );
    h.identity
        .remove_role_assignment(&h.admin, &assignment.to_string())
        .await?;
    assert_eq!(
        failure(
            h.identity
                .create_user(&grace_context, input(), Some("create-henry-1"))
                .await
        ),
        ApplicationError::PermissionDenied,
        "a stored result is not returned to a caller who lost the permission"
    );
    // Without a key, a duplicate is a conflict rather than a second account.
    assert_eq!(
        failure(h.identity.create_user(&h.admin, input(), None).await),
        ApplicationError::Conflict
    );
    Ok(())
}

/// Makes every idempotency receipt write fail, so a command fails after its
/// business writes, audit records and queued mail, just before commit.
async fn fail_receipt_writes(pool: &PgPool, enabled: bool) {
    let statements: &[&'static str] = if enabled {
        &[
            "CREATE FUNCTION test_fail_receipt() RETURNS trigger LANGUAGE plpgsql AS
             $$ BEGIN RAISE EXCEPTION 'injected receipt failure'; END $$",
            "CREATE TRIGGER test_fail_receipt BEFORE INSERT ON command_idempotency
             FOR EACH ROW EXECUTE FUNCTION test_fail_receipt()",
        ]
    } else {
        &["DROP TRIGGER test_fail_receipt ON command_idempotency"]
    };
    for statement in statements {
        sqlx::query(*statement).execute(pool).await.unwrap();
    }
}

/// Pins the command pipeline before modules share it (Phase 05.4 B1): mail
/// queued by a command leaves only after commit, a command that fails just
/// before commit leaves no user, audit record or receipt, a replay writes
/// nothing again, and idempotency keys need a signed-in principal.
#[sqlx::test(migrations = "../../database/migrations")]
async fn the_command_pipeline_sends_mail_only_after_commit(pool: PgPool) -> TestResult {
    let h = harness(pool).await;
    let input = || NewUser {
        username: "ivy.ha",
        email: "ivy.ha@example.vn",
        display_name: "Ivy",
    };
    let created_audits = || async {
        sqlx::query_scalar::<_, i64>(
            "SELECT count(*) FROM audit_records WHERE action = 'identity.user.created'",
        )
        .fetch_one(&h.pool)
        .await
        .unwrap()
    };
    let audits_before = created_audits().await;
    fail_receipt_writes(&h.pool, true).await;
    assert_eq!(
        failure(
            h.identity
                .create_user(&h.admin, input(), Some("create-ivy"))
                .await
        ),
        ApplicationError::Infrastructure
    );
    fail_receipt_writes(&h.pool, false).await;
    assert_eq!(
        h.mail.count("ivy.ha@example.vn"),
        0,
        "no mail for a rolled-back command"
    );
    let users: i64 =
        sqlx::query_scalar("SELECT count(*) FROM identity_users WHERE username = 'ivy.ha'")
            .fetch_one(&h.pool)
            .await?;
    assert_eq!(users, 0, "the user write is rolled back");
    assert_eq!(
        created_audits().await,
        audits_before,
        "the audit record is rolled back"
    );

    let created = h
        .identity
        .create_user(&h.admin, input(), Some("create-ivy"))
        .await?;
    let replay = h
        .identity
        .create_user(&h.admin, input(), Some("create-ivy"))
        .await?;
    assert_eq!(created, replay);
    assert_eq!(h.mail.count("ivy.ha@example.vn"), 1);
    assert_eq!(
        created_audits().await,
        audits_before + 1,
        "a replay is not audited again"
    );
    assert_eq!(
        failure(
            h.identity
                .create_user(&anonymous(), input(), Some("create-ivy"))
                .await
        ),
        ApplicationError::Unauthenticated
    );
    Ok(())
}
