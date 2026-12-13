use crate::harness::*;

#[sqlx::test(migrations = "../database/migrations")]
async fn concurrent_updates_and_workers_preserve_version_order(pool: PgPool) -> TestResult {
    prepare(&pool).await?;
    let id = create(&pool).await?;
    let other = create(&pool).await?;
    let request = context();
    let (a, b) = tokio::join!(
        submit(&pool, &request, Increment::new(id, 0, 2), "a", false),
        submit(&pool, &request, Increment::new(id, 0, 2), "b", false),
    );
    let (winner, loser) = if a.is_ok() { (a, b) } else { (b, a) };
    assert_eq!(winner?, 1);
    assert!(matches!(
        loser.unwrap_err().downcast_ref(),
        Some(ApplicationError::ConcurrencyConflict)
    ));
    submit(&pool, &request, Increment::new(id, 1, 3), "next", false).await?;
    submit(&pool, &request, Increment::new(other, 0, 4), "other", false).await?;

    let w1 = Worker::new(
        pool.clone(),
        vec![ProjectionConsumer::new("read-model")],
        config(),
    )?;
    let w2 = Worker::new(
        pool.clone(),
        vec![ProjectionConsumer::new("read-model")],
        config(),
    )?;
    let (first, second) = tokio::join!(w1.run_once(), w2.run_once());
    let completed = first?.completed + second?.completed;
    assert!((2..=3).contains(&completed));
    let _ = w1.run_once().await?;
    assert_eq!(
        projection(&pool, &request, "read-model", id).await?,
        Some((5, 2))
    );
    assert_eq!(
        projection(&pool, &request, "read-model", other).await?,
        Some((4, 1))
    );
    assert_eq!(outbox_state(&pool, id, 1).await?, ("completed".into(), 1));
    assert_eq!(outbox_state(&pool, id, 2).await?, ("completed".into(), 1));
    assert_eq!(
        outbox_state(&pool, other, 1).await?,
        ("completed".into(), 1)
    );
    Ok(())
}

#[sqlx::test(migrations = "../database/migrations")]
async fn unsubscribed_event_types_do_not_block_subscribed_successors(pool: PgPool) -> TestResult {
    prepare(&pool).await?;
    let id = create(&pool).await?;
    let request = context();
    // The unrouted event precedes the routed one in (version, event ID) order.
    let unrouted = enqueue_unsubscribed(&pool, id, 1).await?;
    submit(&pool, &request, Increment::new(id, 0, 6), "one", false).await?;
    submit(&pool, &request, Increment::new(id, 1, 1), "two", false).await?;

    let worker = Worker::new(
        pool.clone(),
        vec![ProjectionConsumer::new("read-model")],
        config(),
    )?;
    assert_eq!(worker.run_once().await?.completed, 1);
    assert_eq!(worker.run_once().await?.completed, 1);
    assert_eq!(
        projection(&pool, &request, "read-model", id).await?,
        Some((7, 2))
    );
    let untouched: (String, i32) =
        sqlx::query_as("SELECT state, attempt_count FROM outbox_events WHERE event_id = $1")
            .bind(unrouted)
            .fetch_one(&pool)
            .await?;
    assert_eq!(untouched, ("pending".into(), 0));
    Ok(())
}

#[sqlx::test(migrations = "../database/migrations")]
async fn claim_skips_a_locked_aggregate_without_overtaking_its_head(pool: PgPool) -> TestResult {
    prepare(&pool).await?;
    let locked = create(&pool).await?;
    let independent = create(&pool).await?;
    let request = context();
    submit(
        &pool,
        &request,
        Increment::new(locked, 0, 1),
        "first",
        false,
    )
    .await?;
    submit(
        &pool,
        &request,
        Increment::new(locked, 1, 1),
        "second",
        false,
    )
    .await?;
    submit(
        &pool,
        &request,
        Increment::new(independent, 0, 1),
        "independent",
        false,
    )
    .await?;

    let mut lock = pool.begin().await?;
    sqlx::query("SELECT event_id FROM outbox_events WHERE aggregate_id = $1 AND aggregate_version = 1 FOR UPDATE")
        .bind(locked.as_uuid()).execute(lock.as_mut()).await?;
    let worker = Worker::new(
        pool.clone(),
        vec![ProjectionConsumer::new("read-model")],
        config(),
    )?;
    let result = tokio::time::timeout(Duration::from_secs(5), worker.run_once()).await??;
    assert_eq!(result.completed, 1);
    assert_eq!(
        projection(&pool, &request, "read-model", independent).await?,
        Some((1, 1))
    );
    assert_eq!(outbox_state(&pool, locked, 2).await?, ("pending".into(), 0));

    lock.rollback().await?;
    assert_eq!(worker.run_once().await?.completed, 1);
    assert_eq!(worker.run_once().await?.completed, 1);
    assert_eq!(
        projection(&pool, &request, "read-model", locked).await?,
        Some((2, 2))
    );
    Ok(())
}

#[sqlx::test(migrations = "../database/migrations")]
async fn concurrent_workers_deliver_each_event_once_in_aggregate_order(pool: PgPool) -> TestResult {
    prepare(&pool).await?;
    let request = context();
    let mut aggregates = Vec::new();
    for _ in 0..3 {
        let id = create(&pool).await?;
        for version in 0..5 {
            submit(
                &pool,
                &request,
                Increment::new(id, version, 1),
                &format!("{id}-{version}"),
                false,
            )
            .await?;
        }
        aggregates.push(id);
    }
    let consumers = || {
        vec![
            ProjectionConsumer::new("read-model"),
            ProjectionConsumer::new("search"),
        ]
    };
    let mut workers = Vec::new();
    for _ in 0..4 {
        let worker = Worker::new(pool.clone(), consumers(), config())?;
        workers.push(tokio::spawn(async move {
            let mut completed = 0;
            for _ in 0..40 {
                completed += worker.run_once().await?.completed;
            }
            Ok::<u64, WorkerError>(completed)
        }));
    }
    let mut completed = 0;
    for worker in workers {
        completed += tokio::time::timeout(Duration::from_secs(60), worker).await???;
    }
    assert_eq!(completed, 15);
    for id in aggregates {
        // The projection rejects any out-of-order or repeated version.
        assert_eq!(
            projection(&pool, &request, "read-model", id).await?,
            Some((5, 5))
        );
        assert_eq!(
            projection(&pool, &request, "search", id).await?,
            Some((5, 5))
        );
    }
    let receipts: i64 = sqlx::query_scalar("SELECT count(*) FROM consumer_inbox")
        .fetch_one(&pool)
        .await?;
    assert_eq!(receipts, 30);
    Ok(())
}
