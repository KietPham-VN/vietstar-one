use crate::harness::*;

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
