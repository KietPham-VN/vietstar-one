use crate::harness::*;

#[sqlx::test(migrations = "../database/migrations")]
async fn partial_failure_and_restarted_worker_preserve_successful_subscriber(
    pool: PgPool,
) -> TestResult {
    prepare(&pool).await?;
    let id = create(&pool).await?;
    let request = context();
    submit(&pool, &request, Increment::new(id, 0, 7), "one", false).await?;
    submit(&pool, &request, Increment::new(id, 1, 3), "two", false).await?;
    let stable = ProjectionConsumer::new("a-stable");
    let failing = ProjectionConsumer {
        name: "z-failing",
        fault: Fault::FailOnce(Arc::new(AtomicBool::new(true))),
    };
    let worker = Worker::new(pool.clone(), vec![stable.clone(), failing], config())?;
    assert_eq!(worker.run_once().await?.retried, 1);
    drop(worker);
    assert_eq!(
        projection(&pool, &request, "a-stable", id).await?,
        Some((7, 1))
    );
    assert_eq!(projection(&pool, &request, "z-failing", id).await?, None);
    let delayed: bool = sqlx::query_scalar("SELECT next_attempt_at > clock_timestamp() FROM outbox_events WHERE aggregate_id = $1 AND aggregate_version = 1")
        .bind(id.as_uuid()).fetch_one(&pool).await?;
    assert!(delayed);
    let restarted = Worker::new(
        pool.clone(),
        vec![stable, ProjectionConsumer::new("z-failing")],
        config(),
    )?;
    assert_eq!(restarted.run_once().await?.claimed, 0);
    make_due(&pool, id).await?;
    assert_eq!(restarted.run_once().await?.completed, 1);
    assert_eq!(
        projection(&pool, &request, "a-stable", id).await?,
        Some((7, 1))
    );
    assert_eq!(
        projection(&pool, &request, "z-failing", id).await?,
        Some((7, 1))
    );
    assert_eq!(restarted.run_once().await?.completed, 1);
    assert_eq!(
        projection(&pool, &request, "a-stable", id).await?,
        Some((10, 2))
    );
    Ok(())
}

#[sqlx::test(migrations = "../database/migrations")]
async fn exhausted_event_blocks_later_versions(pool: PgPool) -> TestResult {
    prepare(&pool).await?;
    let id = create(&pool).await?;
    let request = context();
    submit(&pool, &request, Increment::new(id, 0, 1), "one", false).await?;
    submit(&pool, &request, Increment::new(id, 1, 1), "two", false).await?;
    let policy = WorkerConfig {
        max_attempts: 2,
        ..config()
    };
    for attempt in 1..=2 {
        let handler = ProjectionConsumer {
            name: "read-model",
            fault: Fault::FailOnce(Arc::new(AtomicBool::new(true))),
        };
        let worker = Worker::new(pool.clone(), vec![handler], policy.clone())?;
        let stats = worker.run_once().await?;
        if attempt == 1 {
            assert_eq!(stats.retried, 1);
            make_due(&pool, id).await?;
        } else {
            assert_eq!(stats.dead_lettered, 1);
        }
    }
    assert_eq!(outbox_state(&pool, id, 1).await?, ("dead".into(), 2));
    assert_eq!(outbox_state(&pool, id, 2).await?, ("pending".into(), 0));
    let worker = Worker::new(
        pool.clone(),
        vec![ProjectionConsumer::new("read-model")],
        config(),
    )?;
    assert_eq!(worker.run_once().await?.claimed, 0);
    assert_eq!(projection(&pool, &request, "read-model", id).await?, None);
    Ok(())
}

#[sqlx::test(migrations = "../database/migrations")]
async fn permanent_failure_dead_letters_and_confirmed_replay_resumes_order(
    pool: PgPool,
) -> TestResult {
    prepare(&pool).await?;
    let id = create(&pool).await?;
    let request = context();
    submit(&pool, &request, Increment::new(id, 0, 4), "one", false).await?;
    submit(&pool, &request, Increment::new(id, 1, 5), "two", false).await?;
    let rejecting = ProjectionConsumer {
        name: "read-model",
        fault: Fault::RejectOnce(Arc::new(AtomicBool::new(true))),
    };
    let worker = Worker::new(pool.clone(), vec![rejecting], config())?;
    let stats = worker.run_once().await?;
    assert_eq!((stats.claimed, stats.dead_lettered), (1, 1));
    assert_eq!(outbox_state(&pool, id, 1).await?, ("dead".into(), 1));
    assert_eq!(worker.run_once().await?.claimed, 0);

    let dead = dead_letters(&pool, 10).await?;
    assert_eq!(dead.len(), 1);
    assert_eq!(
        (dead[0].aggregate_version, dead[0].last_failure.as_str()),
        (1, "handler_permanent")
    );
    let blocked: uuid::Uuid = sqlx::query_scalar(
        "SELECT event_id FROM outbox_events WHERE aggregate_id = $1 AND aggregate_version = 2",
    )
    .bind(id.as_uuid())
    .fetch_one(&pool)
    .await?;
    assert!(matches!(
        replay_dead(&pool, blocked, "operator check").await,
        Err(RecoveryError::NotDead)
    ));
    assert!(matches!(
        replay_dead(&pool, dead[0].event_id, "  ").await,
        Err(RecoveryError::Reason)
    ));
    replay_dead(&pool, dead[0].event_id, "fixture bug fixed").await?;
    assert!(matches!(
        replay_dead(&pool, dead[0].event_id, "again").await,
        Err(RecoveryError::NotDead)
    ));
    assert_eq!(queue_status(&pool).await?.dead, 0);
    assert_eq!(
        operator_audits(&pool, dead[0].event_id).await?,
        ["outbox.event.replayed"]
    );

    assert_eq!(worker.run_once().await?.completed, 1);
    assert_eq!(worker.run_once().await?.completed, 1);
    assert_eq!(outbox_state(&pool, id, 1).await?, ("completed".into(), 1));
    assert_eq!(
        projection(&pool, &request, "read-model", id).await?,
        Some((9, 2))
    );
    Ok(())
}

#[sqlx::test(migrations = "../database/migrations")]
async fn consumer_that_ends_its_transaction_is_dead_lettered(pool: PgPool) -> TestResult {
    prepare(&pool).await?;
    let id = create(&pool).await?;
    let request = context();
    submit(&pool, &request, Increment::new(id, 0, 2), "one", false).await?;
    let misbehaving = ProjectionConsumer {
        name: "read-model",
        fault: Fault::CommitsItself,
    };
    let worker = Worker::new(pool.clone(), vec![misbehaving], config())?;
    let stats = worker.run_once().await?;
    assert_eq!((stats.claimed, stats.dead_lettered), (1, 1));
    assert_eq!(outbox_state(&pool, id, 1).await?, ("dead".into(), 1));
    assert_eq!(
        dead_letters(&pool, 10).await?[0].last_failure,
        "handler_permanent"
    );
    // Nothing the consumer wrote before trying to commit survived.
    assert_eq!(projection(&pool, &request, "read-model", id).await?, None);
    Ok(())
}

#[sqlx::test(migrations = "../database/migrations")]
async fn claim_recovers_after_worker_crash_between_subscriber_commits(pool: PgPool) -> TestResult {
    prepare(&pool).await?;
    let id = create(&pool).await?;
    let request = context();
    submit(&pool, &request, Increment::new(id, 0, 8), "crash", false).await?;

    let stable = ProjectionConsumer::new("first");
    let entered = Arc::new(Notify::new());
    let paused = ProjectionConsumer {
        name: "second",
        fault: Fault::Pause {
            entered: entered.clone(),
            release: Arc::new(Notify::new()),
        },
    };
    let worker = Worker::new(pool.clone(), vec![stable.clone(), paused], config())?;
    let abandoned = tokio::spawn(async move { worker.run_once().await });
    tokio::time::timeout(Duration::from_secs(5), entered.notified()).await?;
    abandoned.abort();
    assert!(abandoned.await.unwrap_err().is_cancelled());
    assert_eq!(
        projection(&pool, &request, "first", id).await?,
        Some((8, 1))
    );
    assert_eq!(projection(&pool, &request, "second", id).await?, None);
    expire_lease(&pool, id).await?;

    let restarted = Worker::new(
        pool.clone(),
        vec![stable, ProjectionConsumer::new("second")],
        config(),
    )?;
    assert_eq!(restarted.run_once().await?.completed, 1);
    assert_eq!(outbox_state(&pool, id, 1).await?, ("completed".into(), 2));
    assert_eq!(
        projection(&pool, &request, "first", id).await?,
        Some((8, 1))
    );
    assert_eq!(
        projection(&pool, &request, "second", id).await?,
        Some((8, 1))
    );
    Ok(())
}

#[sqlx::test(migrations = "../database/migrations")]
async fn final_attempt_lost_ack_reconciles_committed_inbox(pool: PgPool) -> TestResult {
    prepare(&pool).await?;
    let id = create(&pool).await?;
    let request = context();
    submit(&pool, &request, Increment::new(id, 0, 3), "final", false).await?;
    let policy = WorkerConfig {
        max_attempts: 1,
        ..config()
    };
    let worker = Worker::new(
        pool.clone(),
        vec![ProjectionConsumer::new("read-model")],
        policy,
    )?;
    assert_eq!(worker.run_once().await?.completed, 1);

    // Reconstruct the state left if the inbox/effect commit succeeded but the
    // process exited before writing the final acknowledgement.
    sqlx::query(
        "UPDATE outbox_events
         SET state = 'processing', processed_at = NULL, lease_owner = $2, lease_token = $3,
             lease_expires_at = clock_timestamp() - interval '1 second'
         WHERE aggregate_id = $1",
    )
    .bind(id.as_uuid())
    .bind(uuid::Uuid::now_v7())
    .bind(uuid::Uuid::now_v7())
    .execute(&pool)
    .await?;
    let result = worker.run_once().await?;
    assert_eq!(result.completed, 1);
    assert_eq!(result.claimed, 0);
    assert_eq!(outbox_state(&pool, id, 1).await?, ("completed".into(), 1));
    assert_eq!(
        projection(&pool, &request, "read-model", id).await?,
        Some((3, 1))
    );
    Ok(())
}

#[sqlx::test(migrations = "../database/migrations")]
async fn replay_after_partial_delivery_runs_only_the_missing_subscriber(
    pool: PgPool,
) -> TestResult {
    prepare(&pool).await?;
    let id = create(&pool).await?;
    let request = context();
    submit(&pool, &request, Increment::new(id, 0, 4), "one", false).await?;
    let rejecting = ProjectionConsumer {
        name: "z-rejecting",
        fault: Fault::RejectOnce(Arc::new(AtomicBool::new(true))),
    };
    let worker = Worker::new(
        pool.clone(),
        vec![ProjectionConsumer::new("a-stable"), rejecting],
        config(),
    )?;
    assert_eq!(worker.run_once().await?.dead_lettered, 1);
    assert_eq!(
        projection(&pool, &request, "a-stable", id).await?,
        Some((4, 1))
    );

    replay_dead(&pool, event_id(&pool, id, 1).await?, "subscriber fixed").await?;
    assert_eq!(worker.run_once().await?.completed, 1);
    // "a-stable" was not delivered twice: its inbox receipt survived the replay.
    assert_eq!(
        projection(&pool, &request, "a-stable", id).await?,
        Some((4, 1))
    );
    assert_eq!(
        projection(&pool, &request, "z-rejecting", id).await?,
        Some((4, 1))
    );
    let replays: i32 =
        sqlx::query_scalar("SELECT replay_count FROM outbox_events WHERE aggregate_id = $1")
            .bind(id.as_uuid())
            .fetch_one(&pool)
            .await?;
    assert_eq!(replays, 1);
    Ok(())
}

#[sqlx::test(migrations = "../database/migrations")]
async fn skipping_a_dead_event_is_audited_and_unblocks_its_aggregate(pool: PgPool) -> TestResult {
    prepare(&pool).await?;
    let id = create(&pool).await?;
    let request = context();
    submit(&pool, &request, Increment::new(id, 0, 4), "one", false).await?;
    submit(&pool, &request, Increment::new(id, 1, 5), "two", false).await?;
    let rejecting = ProjectionConsumer {
        name: "read-model",
        fault: Fault::RejectOnce(Arc::new(AtomicBool::new(true))),
    };
    let worker = Worker::new(pool.clone(), vec![rejecting], config())?;
    assert_eq!(worker.run_once().await?.dead_lettered, 1);
    assert_eq!(worker.run_once().await?.claimed, 0);

    let dead = event_id(&pool, id, 1).await?;
    assert!(matches!(
        skip_dead(&pool, dead, "").await,
        Err(RecoveryError::Reason)
    ));
    skip_dead(&pool, dead, "payload predates the v2 projection").await?;
    assert!(matches!(
        skip_dead(&pool, dead, "again").await,
        Err(RecoveryError::NotDead)
    ));
    assert_eq!(outbox_state(&pool, id, 1).await?, ("skipped".into(), 1));
    assert_eq!(
        operator_audits(&pool, dead).await?,
        ["outbox.event.skipped"]
    );
    let status = queue_status(&pool).await?;
    assert_eq!((status.dead, status.skipped), (0, 1));

    // Version 2 is delivered. The fixture projection only accepts a version 1
    // start, so the consumer rejects it: the event dead-letters on its own
    // merits instead of being silently dropped.
    let stats = worker.run_once().await?;
    assert_eq!(stats.claimed, 1);
    assert_eq!(outbox_state(&pool, id, 2).await?.1, 1);
    Ok(())
}
