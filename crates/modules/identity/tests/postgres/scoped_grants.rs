use crate::harness::*;

#[sqlx::test(migrations = "../../database/migrations")]
async fn scoped_grants_filter_rows_and_counts_in_sql(pool: PgPool) -> TestResult {
    sqlx::raw_sql(
        "CREATE TABLE fixture_branch (id uuid PRIMARY KEY);
         CREATE TABLE fixture_record (
            id uuid PRIMARY KEY, branch_id uuid, warehouse_id uuid, name text NOT NULL
         );",
    )
    .execute(&pool)
    .await?;
    let (branch_a, branch_b) = (Uuid::now_v7(), Uuid::now_v7());
    for branch in [branch_a, branch_b] {
        sqlx::query("INSERT INTO fixture_branch (id) VALUES ($1)")
            .bind(branch)
            .execute(&pool)
            .await?;
    }
    for (name, branch) in [
        ("a1", branch_a),
        ("a2", branch_a),
        ("a3", branch_a),
        ("b1", branch_b),
    ] {
        sqlx::query("INSERT INTO fixture_record (id, branch_id, name) VALUES ($1, $2, $3)")
            .bind(Uuid::now_v7())
            .bind(branch)
            .bind(name)
            .execute(&pool)
            .await?;
    }
    let h = harness_with(pool, Arc::new(FixtureBranches)).await;
    let (ivan, ivan_context) = h.user("ivan.mai").await;
    let (_, jade_context) = h.user("jade.cao").await;
    h.identity
        .grant_permission(
            &h.admin,
            &ivan.id.to_string(),
            Permission::UsersRead.code(),
            Scope::Branch(branch_a),
            None,
        )
        .await?;
    assert_eq!(
        failure(
            h.identity
                .grant_permission(
                    &h.admin,
                    &ivan.id.to_string(),
                    Permission::UsersRead.code(),
                    Scope::Branch(Uuid::now_v7()),
                    None,
                )
                .await
        ),
        ApplicationError::InvalidInput,
        "a scope must name an existing resource"
    );

    async fn visible(
        pool: &PgPool,
        context: &ExecutionContext,
        after: Option<&str>,
        limit: i64,
    ) -> Result<(Vec<String>, i64), ApplicationError> {
        let mut connection = pool
            .acquire()
            .await
            .map_err(|_| ApplicationError::Infrastructure)?;
        let (_, allowed) =
            policy::allowed_scopes(&mut connection, context, Permission::UsersRead).await?;
        let mut rows = QueryBuilder::new("SELECT name FROM fixture_record WHERE true");
        policy::push_scope_filter(
            &mut rows,
            &allowed,
            "branch_id",
            "warehouse_id",
            Some(("fixture.record", "id")),
        );
        if let Some(after) = after {
            rows.push(" AND name > ").push_bind(after.to_owned());
        }
        rows.push(" ORDER BY name LIMIT ").push_bind(limit);
        let names = rows
            .build_query_scalar()
            .fetch_all(&mut *connection)
            .await
            .map_err(|_| ApplicationError::Infrastructure)?;
        let mut count = QueryBuilder::new("SELECT count(*) FROM fixture_record WHERE true");
        policy::push_scope_filter(&mut count, &allowed, "branch_id", "warehouse_id", None);
        let total = count
            .build_query_scalar()
            .fetch_one(&mut *connection)
            .await
            .map_err(|_| ApplicationError::Infrastructure)?;
        Ok((names, total))
    }

    let (names, total) = visible(&h.pool, &ivan_context, None, 10).await?;
    assert_eq!(
        (names, total),
        (vec!["a1".into(), "a2".into(), "a3".into()], 3)
    );
    let (page, _) = visible(&h.pool, &ivan_context, Some("a2"), 10).await?;
    assert_eq!(page, ["a3"], "pagination stays inside the allowed scope");
    let (all, total) = visible(&h.pool, &h.admin, None, 10).await?;
    assert_eq!((all.len(), total), (4, 4));
    assert_eq!(
        failure(visible(&h.pool, &jade_context, None, 10).await),
        ApplicationError::PermissionDenied,
        "an empty scope grants nothing"
    );
    // A branch grant does not authorize global identity administration.
    assert_eq!(
        failure(h.list_users(&ivan_context).await),
        ApplicationError::PermissionDenied
    );

    // Production accepts only the global scope until scope registries exist.
    let production = Identity::new(
        h.pool.clone(),
        hasher(2),
        IdentityConfig::default(),
        h.mail.clone(),
        Arc::new(GlobalScopeOnly),
    )?;
    assert_eq!(
        failure(
            production
                .grant_permission(
                    &h.admin,
                    &ivan.id.to_string(),
                    Permission::RolesRead.code(),
                    Scope::Branch(branch_a),
                    None
                )
                .await
        ),
        ApplicationError::InvalidInput
    );
    Ok(())
}
