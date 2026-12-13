use crate::harness::*;

#[sqlx::test(migrations = "../database/migrations")]
async fn retention_removes_only_finished_and_unroutable_events(pool: PgPool) -> TestResult {
    prepare(&pool).await?;
    let id = create(&pool).await?;
    let request = context();
    let unrouted = enqueue_unsubscribed(&pool, id, 1).await?;
    submit(&pool, &request, Increment::new(id, 0, 1), "one", false).await?;
    submit(&pool, &request, Increment::new(id, 1, 1), "two", false).await?;
    submit(&pool, &request, Increment::new(id, 2, 1), "three", false).await?;
    let worker = Worker::new(
        pool.clone(),
        vec![ProjectionConsumer::new("read-model")],
        config(),
    )?;
    assert_eq!(worker.run_once().await?.completed, 1);
    let completed = event_id(&pool, id, 1).await?;
    // Version 2 is dead, version 3 waits behind it.
    let dead = event_id(&pool, id, 2).await?;
    sqlx::query(
        "UPDATE outbox_events SET state = 'dead', attempt_count = 3, last_failure = 'handler_permanent',
             processed_at = clock_timestamp() WHERE event_id = $1",
    )
    .bind(dead)
    .execute(&pool)
    .await?;
    let waiting = event_id(&pool, id, 3).await?;

    // Nothing is old enough yet.
    assert_eq!(
        purge(&pool, Duration::from_secs(3600), 100).await?,
        Purged::default()
    );
    sqlx::query(
        "UPDATE outbox_events SET created_at = created_at - INTERVAL '2 days',
             processed_at = processed_at - INTERVAL '2 days'",
    )
    .execute(&pool)
    .await?;
    assert_eq!(
        purge(&pool, Duration::from_secs(86_400), 100).await?,
        Purged {
            finished: 1,
            unrouted: 1
        }
    );
    let remaining: Vec<uuid::Uuid> =
        sqlx::query_scalar("SELECT event_id FROM outbox_events ORDER BY event_id")
            .fetch_all(&pool)
            .await?;
    let mut expected = vec![dead, waiting];
    expected.sort();
    assert_eq!(remaining, expected);
    assert!(!remaining.contains(&completed) && !remaining.contains(&unrouted));
    let receipts: i64 = sqlx::query_scalar("SELECT count(*) FROM consumer_inbox")
        .fetch_one(&pool)
        .await?;
    assert_eq!(receipts, 0);

    // The removed event is gone for good: a replay finds nothing to run again.
    assert!(matches!(
        replay_dead(&pool, completed, "retry").await,
        Err(RecoveryError::NotDead)
    ));
    assert_eq!(worker.run_once().await?.claimed, 0);
    assert_eq!(
        projection(&pool, &request, "read-model", id).await?,
        Some((1, 1))
    );
    Ok(())
}

#[sqlx::test(migrations = "../database/migrations")]
async fn retention_keeps_unattempted_events_a_registered_route_covers(pool: PgPool) -> TestResult {
    prepare(&pool).await?;
    let id = create(&pool).await?;
    let request = context();
    submit(&pool, &request, Increment::new(id, 0, 1), "one", false).await?;
    sqlx::query("UPDATE outbox_events SET created_at = created_at - INTERVAL '2 days'")
        .execute(&pool)
        .await?;
    // No registry yet: no route covers it, so it is unroutable backlog.
    // Register first, as a deployed worker does, and it must stay.
    let worker = Worker::new(
        pool.clone(),
        vec![ProjectionConsumer::new("read-model")],
        config(),
    )?;
    worker.register().await?;
    assert_eq!(
        purge(&pool, Duration::from_secs(86_400), 100).await?,
        Purged::default()
    );
    assert_eq!(worker.run_once().await?.completed, 1);
    Ok(())
}
