use crate::harness::*;

#[sqlx::test(migrations = "../../database/migrations")]
async fn delegation_never_exceeds_the_actors_own_authority(pool: PgPool) -> TestResult {
    let h = harness(pool).await;
    let (dave, dave_context) = h.user("dave.pham").await;
    let (erin, _) = h.user("erin.vo").await;
    let delegator = h
        .role(
            "Delegator",
            &[
                Permission::UsersRead,
                Permission::UsersDisable,
                Permission::RolesRead,
                Permission::RolesAssign,
                Permission::RolesCreate,
                Permission::PermissionsGrant,
            ],
        )
        .await;
    h.assign(&dave, delegator).await;
    let readers = h.role("Readers", &[Permission::UsersRead]).await;
    let auditors = h.role("Auditors", &[Permission::AuditRead]).await;
    let roles = h.identity.list_roles(&h.admin).await?;
    let administrator = roles.iter().find(|role| role.system).unwrap().id;

    let erin_id = erin.id.to_string();
    let assign = |role: Uuid| {
        let (identity, context, erin_id) = (&h.identity, &dave_context, &erin_id);
        async move {
            identity
                .assign_role(context, erin_id, &role.to_string(), Scope::Global, None)
                .await
        }
    };
    assert!(assign(readers).await.is_ok());
    assert_eq!(
        failure(assign(auditors).await),
        ApplicationError::PermissionDenied
    );
    assert_eq!(
        failure(assign(administrator).await),
        ApplicationError::PermissionDenied
    );
    assert_eq!(
        failure(
            h.identity
                .create_role(
                    &dave_context,
                    "Escalate",
                    "",
                    &[Permission::AuditRead.code().into()],
                    None
                )
                .await
        ),
        ApplicationError::PermissionDenied
    );
    assert!(
        h.identity
            .create_role(
                &dave_context,
                "Subset",
                "",
                &[Permission::UsersRead.code().into()],
                None
            )
            .await
            .is_ok()
    );
    let grant = |permission: Permission| {
        h.identity.grant_permission(
            &dave_context,
            &erin_id,
            permission.code(),
            Scope::Global,
            None,
        )
    };
    assert_eq!(
        failure(grant(Permission::SessionsRevoke).await),
        ApplicationError::PermissionDenied
    );
    assert!(grant(Permission::UsersDisable).await.is_ok());

    // Dave may administer Erin, whose access is a subset of his, but not the administrator.
    let admin_view = h
        .identity
        .get_user(&h.admin, &h.admin_id.to_string())
        .await?;
    assert_eq!(
        failure(
            h.identity
                .set_user_enabled(
                    &dave_context,
                    &h.admin_id.to_string(),
                    admin_view.version,
                    false
                )
                .await
        ),
        ApplicationError::PermissionDenied
    );
    let erin_view = h.identity.get_user(&h.admin, &erin.id.to_string()).await?;
    assert!(
        h.identity
            .set_user_enabled(
                &dave_context,
                &erin.id.to_string(),
                erin_view.version,
                false
            )
            .await
            .is_ok()
    );

    // The system role cannot be edited or deleted, even by an administrator.
    let system = h
        .identity
        .get_role(&h.admin, &administrator.to_string())
        .await?;
    assert_eq!(
        failure(
            h.identity
                .update_role(
                    &h.admin,
                    &administrator.to_string(),
                    system.version,
                    "Renamed",
                    "",
                    &[]
                )
                .await
        ),
        ApplicationError::FailedPrecondition
    );
    assert_eq!(
        failure(
            h.identity
                .delete_role(&h.admin, &administrator.to_string(), system.version)
                .await
        ),
        ApplicationError::FailedPrecondition
    );
    // System assignments are global and permanent.
    assert_eq!(
        failure(
            h.identity
                .assign_role(
                    &h.admin,
                    &dave.id.to_string(),
                    &administrator.to_string(),
                    Scope::Global,
                    Some(chrono::Utc::now() + chrono::Duration::days(1)),
                )
                .await
        ),
        ApplicationError::InvalidInput
    );
    Ok(())
}

#[sqlx::test(migrations = "../../database/migrations")]
async fn the_last_administrator_survives_concurrent_removal(pool: PgPool) -> TestResult {
    let h = harness(pool).await;
    let administrator = h
        .identity
        .list_roles(&h.admin)
        .await?
        .into_iter()
        .find(|role| role.system)
        .unwrap()
        .id;
    let own = h
        .identity
        .list_role_assignments(&h.admin, &h.admin_id.to_string())
        .await?;
    assert_eq!(
        failure(
            h.identity
                .remove_role_assignment(&h.admin, &own[0].id.to_string())
                .await
        ),
        ApplicationError::FailedPrecondition
    );
    let admin_view = h
        .identity
        .get_user(&h.admin, &h.admin_id.to_string())
        .await?;
    assert_eq!(
        failure(
            h.identity
                .set_user_enabled(&h.admin, &h.admin_id.to_string(), admin_view.version, false)
                .await
        ),
        ApplicationError::FailedPrecondition
    );

    // Two administrators remove each other at the same time: one must remain.
    let (frank, frank_context) = h.user("frank.do").await;
    let frank_assignment = h.assign(&frank, administrator).await;
    let (frank_assignment, root_assignment) = (frank_assignment.to_string(), own[0].id.to_string());
    let (left, right) = tokio::join!(
        h.identity
            .remove_role_assignment(&h.admin, &frank_assignment),
        h.identity
            .remove_role_assignment(&frank_context, &root_assignment),
    );
    assert!(left.is_err() || right.is_err());
    assert_eq!(maintenance::active_administrators(&h.pool).await?, 1);

    // And disabling each other concurrently.
    let survivor = if left.is_err() {
        &frank_context
    } else {
        &h.admin
    };
    // Either administrator may win the race above, so the survivor creates the
    // next one: the root administrator may no longer hold any permission.
    let (gina, gina_context) = h.user_by(survivor, "gina.ho").await;
    h.identity
        .assign_role(
            survivor,
            &gina.id.to_string(),
            &administrator.to_string(),
            Scope::Global,
            None,
        )
        .await?;
    let survivor_id = match survivor.actor {
        Actor::Principal(id) => id.as_uuid(),
        _ => unreachable!(),
    };
    let survivor_view = h
        .identity
        .get_user(survivor, &survivor_id.to_string())
        .await?;
    let gina_view = h.identity.get_user(survivor, &gina.id.to_string()).await?;
    let (gina_id, survivor_id) = (gina.id.to_string(), survivor_id.to_string());
    let (left, right) = tokio::join!(
        h.identity
            .set_user_enabled(survivor, &gina_id, gina_view.version, false),
        h.identity
            .set_user_enabled(&gina_context, &survivor_id, survivor_view.version, false),
    );
    assert!(left.is_err() || right.is_err());
    assert_eq!(maintenance::active_administrators(&h.pool).await?, 1);
    Ok(())
}

#[sqlx::test(migrations = "../../database/migrations")]
async fn removing_access_requires_delegation_and_dominance(pool: PgPool) -> TestResult {
    let h = harness(pool).await;
    let administrator = h
        .identity
        .list_roles(&h.admin)
        .await?
        .into_iter()
        .find(|role| role.system)
        .unwrap()
        .id;
    let (frank, frank_context) = h.user("frank.do").await;
    let frank_assignment = h.assign(&frank, administrator).await.to_string();

    // Lena holds the whole catalog until tomorrow, and `roles.assign` and
    // `permissions.revoke` permanently.
    let (lena, lena_context) = h.user("lena.ha").await;
    let tomorrow = chrono::Utc::now() + chrono::Duration::days(1);
    for permission in Permission::ALL {
        let permanent = matches!(
            permission,
            Permission::RolesAssign | Permission::PermissionsRevoke
        );
        h.identity
            .grant_permission(
                &h.admin,
                &lena.id.to_string(),
                permission.code(),
                Scope::Global,
                (!permanent).then_some(tomorrow),
            )
            .await?;
    }
    assert_eq!(
        failure(
            h.identity
                .remove_role_assignment(&lena_context, &frank_assignment)
                .await
        ),
        ApplicationError::PermissionDenied,
        "temporary authority cannot strip a permanent administrator"
    );
    assert_eq!(maintenance::active_administrators(&h.pool).await?, 2);

    // The same holds for direct grants: a permanent grant needs a permanent
    // delegator, while one that lapses before Lena's own may be revoked.
    let (nam, _) = h.user("nam.ta").await;
    let permanent = h.grant(&nam, Permission::UsersRead).await;
    assert_eq!(
        failure(
            h.identity
                .revoke_permission(&lena_context, &permanent.to_string())
                .await
        ),
        ApplicationError::PermissionDenied
    );
    let (mai, _) = h.user("mai.lam").await;
    let brief = h
        .identity
        .grant_permission(
            &h.admin,
            &mai.id.to_string(),
            Permission::UsersRead.code(),
            Scope::Global,
            Some(chrono::Utc::now() + chrono::Duration::hours(1)),
        )
        .await?
        .id;
    h.identity
        .revoke_permission(&lena_context, &brief.to_string())
        .await?;

    // Delegating the removed permission is not enough without dominating the holder.
    let (dave, dave_context) = h.user("dave.pham").await;
    let delegator = h
        .role(
            "Delegator",
            &[Permission::RolesAssign, Permission::UsersRead],
        )
        .await;
    h.assign(&dave, delegator).await;
    let (erin, _) = h.user("erin.vo").await;
    let readers = h.role("Readers", &[Permission::UsersRead]).await;
    let erin_readers = h.assign(&erin, readers).await.to_string();
    h.grant(&erin, Permission::AuditRead).await;
    assert_eq!(
        failure(
            h.identity
                .remove_role_assignment(&dave_context, &erin_readers)
                .await
        ),
        ApplicationError::PermissionDenied
    );
    let (gia, _) = h.user("gia.ho").await;
    let gia_readers = h.assign(&gia, readers).await.to_string();
    h.identity
        .remove_role_assignment(&dave_context, &gia_readers)
        .await?;

    // Giving up one's own access is unchanged: Frank may leave the
    // Administrator role while another administrator remains.
    h.identity
        .remove_role_assignment(&frank_context, &frank_assignment)
        .await?;
    assert_eq!(maintenance::active_administrators(&h.pool).await?, 1);
    Ok(())
}

#[sqlx::test(migrations = "../../database/migrations")]
async fn dominance_checks_lock_the_targets_roles(pool: PgPool) -> TestResult {
    let h = harness(pool).await;
    let (nora, _) = h.user("nora.vu").await;
    let readers = h.role("Readers", &[Permission::UsersRead]).await;
    h.assign(&nora, readers).await;

    // Hold Nora's session rows so the command stops after authorizing, with
    // every lock it took still held.
    let mut blocker = h.pool.begin().await?;
    sqlx::query("SELECT 1 FROM identity_sessions WHERE user_id = $1 FOR UPDATE")
        .bind(nora.id)
        .execute(&mut *blocker)
        .await?;
    let (identity, admin, target) = (h.identity.clone(), h.admin, nora.id.to_string());
    let command = tokio::spawn(async move { identity.revoke_user_sessions(&admin, &target).await });
    assert!(
        eventually(async || {
            let waiting: i64 = sqlx::query_scalar(
                "SELECT count(*) FROM pg_stat_activity
                 WHERE datname = current_database() AND wait_event_type = 'Lock'",
            )
            .fetch_one(&h.pool)
            .await
            .unwrap();
            waiting > 0
        })
        .await,
        "the command must wait on the session rows"
    );
    // A role update needs the role FOR UPDATE, which the dominance check holds.
    let mut probe = h.pool.acquire().await?;
    let error = sqlx::query("SELECT 1 FROM identity_roles WHERE id = $1 FOR UPDATE NOWAIT")
        .bind(readers)
        .execute(&mut *probe)
        .await
        .expect_err("the target's role is locked until the command commits");
    assert_eq!(
        error
            .as_database_error()
            .and_then(|error| error.code())
            .as_deref(),
        Some("55P03")
    );
    blocker.rollback().await?;
    assert!(command.await?? >= 1);
    sqlx::query("SELECT 1 FROM identity_roles WHERE id = $1 FOR UPDATE NOWAIT")
        .bind(readers)
        .execute(&mut *probe)
        .await?;
    Ok(())
}
