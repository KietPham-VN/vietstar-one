use crate::harness::*;

#[sqlx::test(migrations = "../database/migrations")]
async fn projection_pages_use_tie_breaker_and_validate_cursor_scope(pool: PgPool) -> TestResult {
    use crate::support::projection_page;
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
