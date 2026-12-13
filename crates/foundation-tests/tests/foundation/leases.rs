use crate::harness::*;

#[sqlx::test(migrations = "../database/migrations")]
async fn expired_lease_fences_old_transaction_and_recovers(pool: PgPool) -> TestResult {
    prepare(&pool).await?;
    let id = create(&pool).await?;
    let request = context();
    submit(&pool, &request, Increment::new(id, 0, 9), "one", false).await?;
    let entered = Arc::new(Notify::new());
    let release = Arc::new(Notify::new());
    let paused = ProjectionConsumer {
        name: "read-model",
        fault: Fault::Pause {
            entered: entered.clone(),
            release: release.clone(),
        },
    };
    let old = Worker::new(pool.clone(), vec![paused], config())?;
    let old_attempt = tokio::spawn(async move { old.run_once().await });
    tokio::time::timeout(Duration::from_secs(5), entered.notified()).await?;
    expire_lease(&pool, id).await?;
    let new = Worker::new(
        pool.clone(),
        vec![ProjectionConsumer::new("read-model")],
        config(),
    )?;
    let new_attempt = tokio::spawn(async move { new.run_once().await });
    tokio::time::timeout(Duration::from_secs(5), async {
        loop {
            if outbox_state(&pool, id, 1).await?.1 == 2 {
                return Ok::<(), sqlx::Error>(());
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await??;
    release.notify_one();
    let old_result = tokio::time::timeout(Duration::from_secs(5), old_attempt).await???;
    assert_eq!(old_result.lease_lost, 1);
    let new_result = tokio::time::timeout(Duration::from_secs(5), new_attempt).await???;
    assert_eq!(new_result.completed, 1);
    assert_eq!(outbox_state(&pool, id, 1).await?, ("completed".into(), 2));
    assert_eq!(
        projection(&pool, &request, "read-model", id).await?,
        Some((9, 1))
    );
    Ok(())
}

#[sqlx::test(migrations = "../database/migrations")]
async fn shutdown_drains_current_claim_without_taking_next(pool: PgPool) -> TestResult {
    prepare(&pool).await?;
    let id = create(&pool).await?;
    let request = context();
    submit(&pool, &request, Increment::new(id, 0, 1), "one", false).await?;
    submit(&pool, &request, Increment::new(id, 1, 1), "two", false).await?;
    let entered = Arc::new(Notify::new());
    let release = Arc::new(Notify::new());
    let paused = ProjectionConsumer {
        name: "read-model",
        fault: Fault::Pause {
            entered: entered.clone(),
            release: release.clone(),
        },
    };
    let worker = Worker::new(pool.clone(), vec![paused], config())?;
    let (shutdown_tx, shutdown_rx) = oneshot::channel();
    let run = tokio::spawn(async move {
        worker
            .run_until(async {
                let _ = shutdown_rx.await;
            })
            .await;
    });
    tokio::time::timeout(Duration::from_secs(5), entered.notified()).await?;
    shutdown_tx.send(()).unwrap();
    assert!(!run.is_finished());
    release.notify_one();
    tokio::time::timeout(Duration::from_secs(5), run).await??;
    assert_eq!(outbox_state(&pool, id, 1).await?, ("completed".into(), 1));
    assert_eq!(outbox_state(&pool, id, 2).await?, ("pending".into(), 0));
    Ok(())
}

#[sqlx::test(migrations = "../database/migrations")]
async fn statement_outliving_the_lease_is_cancelled_by_the_database(pool: PgPool) -> TestResult {
    prepare(&pool).await?;
    let id = create(&pool).await?;
    let request = context();
    submit(&pool, &request, Increment::new(id, 0, 3), "one", false).await?;
    let stalling = ProjectionConsumer {
        name: "read-model",
        fault: Fault::Stalls,
    };
    let policy = WorkerConfig {
        lease_duration: Duration::from_millis(400),
        ..config()
    };
    let worker = Worker::new(pool.clone(), vec![stalling], policy)?;
    let started = std::time::Instant::now();
    let stats = worker.run_once().await?;
    assert!(started.elapsed() < Duration::from_secs(10));
    assert_eq!(stats.claimed, 1);
    assert_eq!(stats.completed, 0);
    // The backend that ran pg_sleep was cancelled, not left running.
    let sleeping: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM pg_stat_activity WHERE query LIKE 'SELECT pg_sleep(60)%' AND state = 'active'",
    )
    .fetch_one(&pool)
    .await?;
    assert_eq!(sleeping, 0);
    assert_eq!(projection(&pool, &request, "read-model", id).await?, None);
    Ok(())
}

#[sqlx::test(migrations = "../database/migrations")]
async fn finish_after_lease_takeover_cannot_overwrite_the_new_owner(pool: PgPool) -> TestResult {
    prepare(&pool).await?;
    let id = create(&pool).await?;
    let request = context();
    submit(&pool, &request, Increment::new(id, 0, 1), "one", false).await?;
    let entered = Arc::new(Notify::new());
    let release = Arc::new(Notify::new());
    let failing_late = ProjectionConsumer {
        name: "read-model",
        fault: Fault::Pause {
            entered: entered.clone(),
            release: release.clone(),
        },
    };
    let old = Worker::new(pool.clone(), vec![failing_late], config())?;
    let old_attempt = tokio::spawn(async move { old.run_once().await });
    tokio::time::timeout(Duration::from_secs(5), entered.notified()).await?;
    expire_lease(&pool, id).await?;

    // A second worker takes the event over and holds it.
    let held_entered = Arc::new(Notify::new());
    let held_release = Arc::new(Notify::new());
    let holder = Worker::new(
        pool.clone(),
        vec![ProjectionConsumer {
            name: "read-model",
            fault: Fault::Pause {
                entered: held_entered.clone(),
                release: held_release.clone(),
            },
        }],
        config(),
    )?;
    let holder_attempt = tokio::spawn(async move { holder.run_once().await });
    // The new owner claims the event, then waits on the stale transaction's
    // uncommitted inbox row.
    tokio::time::timeout(Duration::from_secs(5), async {
        loop {
            if outbox_state(&pool, id, 1).await?.1 == 2 {
                return Ok::<(), sqlx::Error>(());
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await??;
    let token_before: uuid::Uuid =
        sqlx::query_scalar("SELECT lease_token FROM outbox_events WHERE aggregate_id = $1")
            .bind(id.as_uuid())
            .fetch_one(&pool)
            .await?;

    // The stale worker wakes up: its fence and its finish must both miss.
    release.notify_one();
    let stale = tokio::time::timeout(Duration::from_secs(5), old_attempt).await???;
    assert_eq!(stale.lease_lost, 1);
    tokio::time::timeout(Duration::from_secs(5), held_entered.notified()).await?;
    let (token_after, attempts, state): (uuid::Uuid, i32, String) = sqlx::query_as(
        "SELECT lease_token, attempt_count, state FROM outbox_events WHERE aggregate_id = $1",
    )
    .bind(id.as_uuid())
    .fetch_one(&pool)
    .await?;
    assert_eq!(
        (token_after, attempts, state.as_str()),
        (token_before, 2, "processing")
    );
    assert_eq!(projection(&pool, &request, "read-model", id).await?, None);

    held_release.notify_one();
    let held = tokio::time::timeout(Duration::from_secs(5), holder_attempt).await???;
    assert_eq!(held.completed, 1);
    assert_eq!(
        projection(&pool, &request, "read-model", id).await?,
        Some((1, 1))
    );
    Ok(())
}
