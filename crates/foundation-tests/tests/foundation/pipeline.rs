use crate::harness::*;

#[sqlx::test(migrations = "../database/migrations")]
async fn command_rollback_replay_and_projection(pool: PgPool) -> TestResult {
    prepare(&pool).await?;
    let id = create(&pool).await?;
    let request = context();
    let command = Increment::new(id, 0, 5);

    assert!(
        submit(&pool, &request, command, "same-key", true)
            .await
            .is_err()
    );
    let before: (i64, i64) =
        sqlx::query_as("SELECT amount, version FROM fixture_aggregate WHERE id = $1")
            .bind(id.as_uuid())
            .fetch_one(&pool)
            .await?;
    assert_eq!(before, (0, 0));
    let journals: (i64, i64, i64) = sqlx::query_as(
        "SELECT (SELECT count(*) FROM outbox_events), (SELECT count(*) FROM audit_records),
                (SELECT count(*) FROM command_idempotency)",
    )
    .fetch_one(&pool)
    .await?;
    assert_eq!(journals, (0, 0, 0));

    let (a, b) = tokio::join!(
        submit(&pool, &request, command, "same-key", false),
        submit(&pool, &request, command, "same-key", false),
    );
    assert_eq!((a?, b?), (1, 1));
    let after: (i64, i64, i64) = sqlx::query_as(
        "SELECT (SELECT count(*) FROM outbox_events), (SELECT count(*) FROM audit_records),
                (SELECT count(*) FROM command_idempotency)",
    )
    .fetch_one(&pool)
    .await?;
    assert_eq!(after, (1, 1, 1));
    let mismatch = submit(&pool, &request, Increment::new(id, 0, 7), "same-key", false)
        .await
        .unwrap_err();
    assert!(
        mismatch
            .downcast_ref::<vietstar_idempotency::IdempotencyError>()
            .is_some()
    );
    let anonymous = vietstar_shared_kernel::ExecutionContext::new(
        request.request_id,
        request.correlation_id,
        None,
        Actor::Anonymous,
    );
    let denied = submit(&pool, &anonymous, command, "same-key", false)
        .await
        .unwrap_err();
    assert!(matches!(
        denied.downcast_ref(),
        Some(ApplicationError::Unauthenticated)
    ));
    let other_principal = submit(&pool, &context(), command, "same-key", false)
        .await
        .unwrap_err();
    assert!(matches!(
        other_principal.downcast_ref(),
        Some(ApplicationError::ConcurrencyConflict)
    ));

    assert_eq!(projection(&pool, &request, "read-model", id).await?, None);
    let worker = Worker::new(
        pool.clone(),
        vec![ProjectionConsumer::new("read-model")],
        config(),
    )?;
    assert_eq!(worker.run_once().await?.completed, 1);
    assert_eq!(
        projection(&pool, &request, "read-model", id).await?,
        Some((5, 1))
    );
    Ok(())
}

/// The shared command pipeline with a module of its own: a failing event step
/// rolls back the business write and the receipt; a replay skips the handler
/// and the event step; anonymous keys are refused.
#[sqlx::test(migrations = "../database/migrations")]
async fn the_shared_command_pipeline_commits_all_or_nothing(pool: PgPool) -> TestResult {
    prepare(&pool).await?;
    let id = create(&pool).await?;
    let request = context();
    let command = Increment::new(id, 0, 5);
    let state = async || -> sqlx::Result<(i64, i64, i64, i64)> {
        sqlx::query_as(
            "SELECT (SELECT amount FROM fixture_aggregate WHERE id = $1),
                    (SELECT version FROM fixture_aggregate WHERE id = $1),
                    (SELECT count(*) FROM outbox_events),
                    (SELECT count(*) FROM command_idempotency)",
        )
        .bind(id.as_uuid())
        .fetch_one(&pool)
        .await
    };

    let refused = run_pipeline(&pool, &request, command, Some("pipeline"), true).await;
    assert_eq!(refused, Err(ApplicationError::FailedPrecondition));
    assert_eq!(
        state().await?,
        (0, 0, 0, 0),
        "nothing of the command remains"
    );

    assert_eq!(
        run_pipeline(&pool, &request, command, Some("pipeline"), false).await,
        Ok(1)
    );
    let replay = run_pipeline(&pool, &request, command, Some("pipeline"), true).await;
    assert_eq!(
        replay,
        Ok(1),
        "a replay runs neither the handler nor the event step"
    );
    assert_eq!(state().await?, (5, 1, 1, 1));

    let stale = run_pipeline(&pool, &request, command, None, false).await;
    assert_eq!(stale, Err(ApplicationError::ConcurrencyConflict));
    let anonymous = ExecutionContext::new(
        RequestId::generate(),
        CorrelationId::generate(),
        None,
        Actor::Anonymous,
    );
    let refused = run_pipeline(&pool, &anonymous, command, Some("pipeline"), false).await;
    assert_eq!(refused, Err(ApplicationError::Unauthenticated));
    Ok(())
}

#[sqlx::test(migrations = "../database/migrations")]
async fn expired_receipts_can_be_reused_and_cleaned_without_removing_active_receipts(
    pool: PgPool,
) -> TestResult {
    prepare(&pool).await?;
    let id = create(&pool).await?;
    let request = context();
    submit(&pool, &request, Increment::new(id, 0, 1), "reusable", false).await?;
    sqlx::query(
        "UPDATE command_idempotency SET completed_at = clock_timestamp() - interval '2 hours',
                 expires_at = clock_timestamp() - interval '1 hour'",
    )
    .execute(&pool)
    .await?;
    assert_eq!(
        submit(&pool, &request, Increment::new(id, 1, 1), "reusable", false).await?,
        2
    );
    submit(&pool, &request, Increment::new(id, 2, 1), "live", false).await?;
    sqlx::query(
        "UPDATE command_idempotency SET completed_at = clock_timestamp() - interval '2 hours',
                 expires_at = clock_timestamp() - interval '1 hour' WHERE response = '2'::jsonb",
    )
    .execute(&pool)
    .await?;
    let mut connection = pool.acquire().await?;
    assert_eq!(
        vietstar_idempotency::cleanup_expired(&mut connection, 1).await?,
        1
    );
    assert_eq!(
        vietstar_idempotency::cleanup_expired(&mut connection, 1).await?,
        0
    );
    assert_eq!(
        submit(&pool, &request, Increment::new(id, 2, 1), "live", false).await?,
        3
    );
    Ok(())
}

/// Audit defect D9: an authorization check and the read it guards share one
/// read-only snapshot, so a change committed between them is not seen.
#[sqlx::test(migrations = "../database/migrations")]
async fn read_snapshots_see_one_point_in_time_and_refuse_writes(pool: PgPool) -> TestResult {
    sqlx::query("CREATE TABLE snapshot_probe (id INT PRIMARY KEY, allowed BOOLEAN NOT NULL)")
        .execute(&pool)
        .await?;
    sqlx::query("INSERT INTO snapshot_probe VALUES (1, TRUE)")
        .execute(&pool)
        .await?;

    let mut tx = vietstar_database::read_snapshot(&pool).await?;
    let (isolation,): (String,) = sqlx::query_as("SHOW transaction_isolation")
        .fetch_one(tx.as_mut())
        .await?;
    assert_eq!(isolation, "repeatable read");
    let check: bool = sqlx::query_scalar("SELECT allowed FROM snapshot_probe WHERE id = 1")
        .fetch_one(tx.as_mut())
        .await?;
    // Another session revokes in between the check and the read.
    sqlx::query("UPDATE snapshot_probe SET allowed = FALSE WHERE id = 1")
        .execute(&pool)
        .await?;
    let read: bool = sqlx::query_scalar("SELECT allowed FROM snapshot_probe WHERE id = 1")
        .fetch_one(tx.as_mut())
        .await?;
    assert_eq!((check, read), (true, true), "both see the same snapshot");
    let write = sqlx::query("UPDATE snapshot_probe SET allowed = TRUE")
        .execute(tx.as_mut())
        .await
        .expect_err("read snapshots are read-only");
    assert_eq!(
        write.as_database_error().and_then(|e| e.code()).as_deref(),
        Some("25006")
    );
    Ok(())
}
