mod support;

use std::{
    sync::{Arc, atomic::AtomicBool},
    time::Duration,
};

use sqlx::PgPool;
use support::{
    Fault, Increment, ProjectionConsumer, TestResult, context, create, enqueue_unsubscribed,
    expire_lease, make_due, outbox_state, prepare, projection, run_pipeline, submit,
};
use tokio::sync::{Notify, oneshot};
use vietstar_application::ApplicationError;
use vietstar_outbox::{
    Purged, RecoveryError, Registration, Worker, WorkerConfig, WorkerError, dead_letters, purge,
    queue_status, replay_dead, skip_dead,
};
use vietstar_shared_kernel::{Actor, CorrelationId, ExecutionContext, RequestId};

fn config() -> WorkerConfig {
    WorkerConfig {
        batch_size: 2,
        max_concurrency: 2,
        poll_interval: Duration::from_millis(25),
        lease_duration: Duration::from_secs(30),
        max_attempts: 3,
        retry_base: Duration::from_secs(5),
        retry_cap: Duration::from_secs(30),
    }
}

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
async fn projection_pages_use_tie_breaker_and_validate_cursor_scope(pool: PgPool) -> TestResult {
    use support::projection_page;
    use vietstar_application::SortDirection::{Ascending, Descending};

    prepare(&pool).await?;
    let request = context();
    let smaller = create(&pool).await?;
    let mut tied = [create(&pool).await?, create(&pool).await?];
    tied.sort_unstable();
    for (index, (id, delta)) in [(smaller, 1), (tied[0], 4), (tied[1], 4)]
        .into_iter()
        .enumerate()
    {
        submit(
            &pool,
            &request,
            Increment::new(id, 0, delta),
            &format!("page-{index}"),
            false,
        )
        .await?;
    }
    let worker = Worker::new(
        pool.clone(),
        vec![ProjectionConsumer::new("read-model")],
        config(),
    )?;
    assert_eq!(worker.run_once().await?.completed, 2);
    assert_eq!(worker.run_once().await?.completed, 1);

    let page = projection_page(&pool, &request, "read-model", 4, Descending, None).await?;
    assert_eq!(page.rows, vec![(4, tied[1].as_uuid())]);
    let next = projection_page(
        &pool,
        &request,
        "read-model",
        4,
        Descending,
        page.next_cursor.clone(),
    )
    .await?;
    assert_eq!(next.rows, vec![(4, tied[0].as_uuid())]);
    assert!(next.next_cursor.is_none());
    let mismatched = projection_page(
        &pool,
        &request,
        "read-model",
        4,
        Ascending,
        page.next_cursor,
    )
    .await
    .unwrap_err();
    assert!(matches!(
        mismatched.downcast_ref(),
        Some(ApplicationError::InvalidInput)
    ));
    Ok(())
}

async fn operator_audits(pool: &PgPool, resource: uuid::Uuid) -> sqlx::Result<Vec<String>> {
    sqlx::query_scalar(
        "SELECT action FROM audit_records WHERE resource_id = $1 AND actor_id IS NULL
         ORDER BY occurred_at, id",
    )
    .bind(resource)
    .fetch_all(pool)
    .await
}

async fn event_id(
    pool: &PgPool,
    id: vietstar_shared_kernel::AggregateId,
    version: i64,
) -> sqlx::Result<uuid::Uuid> {
    sqlx::query_scalar(
        "SELECT event_id FROM outbox_events WHERE aggregate_id = $1 AND aggregate_version = $2",
    )
    .bind(id.as_uuid())
    .bind(version)
    .fetch_one(pool)
    .await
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
async fn worker_with_a_different_registry_claims_and_acknowledges_nothing(
    pool: PgPool,
) -> TestResult {
    prepare(&pool).await?;
    let id = create(&pool).await?;
    let request = context();
    submit(&pool, &request, Increment::new(id, 0, 5), "one", false).await?;

    // The deployed registry has two subscribers.
    let full = Worker::new(
        pool.clone(),
        vec![ProjectionConsumer::new("a"), ProjectionConsumer::new("b")],
        config(),
    )?;
    assert_eq!(full.register().await?, Registration::Registered);

    // A stale replica that only knows "a" must not complete the event for "b".
    let stale = Worker::new(pool.clone(), vec![ProjectionConsumer::new("a")], config())?;
    assert!(matches!(
        stale.run_once().await,
        Err(WorkerError::RegistryMismatch { generation: 1 })
    ));
    assert_eq!(outbox_state(&pool, id, 1).await?, ("pending".into(), 0));
    assert_eq!(projection(&pool, &request, "a", id).await?, None);

    assert_eq!(full.run_once().await?.completed, 1);
    assert_eq!(projection(&pool, &request, "a", id).await?, Some((5, 1)));
    assert_eq!(projection(&pool, &request, "b", id).await?, Some((5, 1)));
    Ok(())
}

#[sqlx::test(migrations = "../database/migrations")]
async fn adopting_a_registry_fences_workers_of_the_previous_one(pool: PgPool) -> TestResult {
    prepare(&pool).await?;
    let id = create(&pool).await?;
    let request = context();
    submit(&pool, &request, Increment::new(id, 0, 2), "one", false).await?;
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

    // An operator deploys a registry with a second subscriber while the old
    // worker holds a live lease. Its delivery must not commit.
    let new = Worker::new(
        pool.clone(),
        vec![
            ProjectionConsumer::new("read-model"),
            ProjectionConsumer::new("search"),
        ],
        config(),
    )?;
    assert_eq!(new.adopt_registry().await?, 2);
    release.notify_one();
    let old_result = tokio::time::timeout(Duration::from_secs(5), old_attempt).await???;
    assert_eq!(old_result.lease_lost, 1);
    assert_eq!(projection(&pool, &request, "read-model", id).await?, None);
    assert_eq!(
        operator_audits(&pool, uuid::Uuid::nil()).await?,
        ["outbox.registry.adopted"]
    );

    expire_lease(&pool, id).await?;
    assert_eq!(new.run_once().await?.completed, 1);
    assert_eq!(
        projection(&pool, &request, "read-model", id).await?,
        Some((2, 1))
    );
    assert_eq!(
        projection(&pool, &request, "search", id).await?,
        Some((2, 1))
    );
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
