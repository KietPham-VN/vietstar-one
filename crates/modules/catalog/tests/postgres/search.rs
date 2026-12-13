use crate::harness::*;

#[sqlx::test(migrations = "../../database/migrations")]
async fn search_ignores_case_and_vietnamese_accents(pool: PgPool) -> TestResult {
    let h = harness(pool).await;
    let products = [
        (
            "ek43",
            "Máy xay cà phê Mahlkönig",
            "Mahlkönig",
            "EK-43",
            "grinder",
            "used",
        ),
        (
            "linea",
            "Máy pha La Marzocco Linea",
            "La Marzocco",
            "Linea PB",
            "espresso_machine",
            "new",
        ),
        (
            "dau-loc",
            "Đầu lọc nước BWT Bestmax",
            "BWT",
            "Bestmax M",
            "water_treatment",
            "new",
        ),
        (
            "tay-cam",
            "Tay cầm 58_mm 100% thép",
            "",
            "",
            "accessory",
            "refurbished",
        ),
    ];
    for (slug, name, brand, model, category, condition) in products {
        let mut product = input(slug);
        product.name = name;
        product.brand = brand;
        product.model = model;
        product.category = category;
        product.condition = condition;
        let created = h.catalog.create_product(&h.admin, &product, None).await?;
        let photographed = h.upload(&created, "").await;
        h.transition(&photographed, Transition::Publish).await;
    }
    let search = |query: &'static str| {
        let catalog = h.catalog.clone();
        async move {
            let mut slugs: Vec<String> = catalog
                .list_published(
                    &ProductFilter {
                        query,
                        ..ProductFilter::default()
                    },
                    50,
                    None,
                )
                .await
                .unwrap()
                .products
                .into_iter()
                .map(|product| product.slug)
                .collect();
            slugs.sort();
            slugs
        }
    };
    assert_eq!(search("may xay").await, ["ek43"]);
    assert_eq!(search("MÁY PHA").await, ["linea"]);
    assert_eq!(search("may").await, ["ek43", "linea"]);
    assert_eq!(search("dau loc").await, ["dau-loc"]);
    assert_eq!(search("ĐẦU LỌC").await, ["dau-loc"]);
    assert_eq!(search("đầu").await, ["dau-loc"]);
    assert_eq!(search("da qua su dung").await, ["ek43"]);
    assert_eq!(search("Đã qua sử dụng").await, ["ek43"]);
    assert_eq!(search("tan trang").await, ["tay-cam"]);
    assert_eq!(search("loc nuoc").await, ["dau-loc"]);
    assert_eq!(search("mahlkonig").await, ["ek43"]);
    assert_eq!(search("ek43").await, ["ek43"]);
    assert_eq!(search("EK-43").await, ["ek43"]);
    assert_eq!(search("la marzocco linea").await, ["linea"]);
    assert_eq!(search("bestmax").await, ["dau-loc"]);
    // Words may come in any order, and every word must match.
    assert_eq!(search("linea marzocco").await, ["linea"]);
    assert!(search("linea grinder-that-is-not-there").await.is_empty());
    // LIKE wildcards are literal.
    assert_eq!(search("100%").await, ["tay-cam"]);
    assert_eq!(search("58_mm").await, ["tay-cam"]);
    assert_eq!(search("%").await, ["tay-cam"]);
    assert_eq!(search("_").await, ["tay-cam"]);
    // Staff search uses the same rules.
    let staff = h
        .catalog
        .list_products(
            &h.admin,
            &ProductFilter {
                query: "may xay mahlkonig",
                ..ProductFilter::default()
            },
            50,
            None,
        )
        .await?;
    assert_eq!(staff.products.len(), 1);
    Ok(())
}

macro_rules! bulk_search {
    () => {
        "SELECT count(*) FROM catalog_products
         WHERE search_text LIKE catalog_search_normalize('%thử nghiệm 54321%')"
    };
}

/// Plan (as JSON text), matches and run time of the bulk search.
async fn timed_search(
    connection: &mut sqlx::PgConnection,
) -> Result<(String, i64, std::time::Duration), sqlx::Error> {
    let plan: serde_json::Value =
        sqlx::query_scalar(concat!("EXPLAIN (FORMAT JSON) ", bulk_search!()))
            .fetch_one(&mut *connection)
            .await?;
    let started = std::time::Instant::now();
    let found: i64 = sqlx::query_scalar(bulk_search!())
        .fetch_one(&mut *connection)
        .await?;
    Ok((plan.to_string(), found, started.elapsed()))
}

#[sqlx::test(migrations = "../../database/migrations")]
async fn search_uses_the_trigram_index(pool: PgPool) -> TestResult {
    let _h = harness(pool.clone()).await;
    // 100,000 products. At catalog sizes a sequential scan can be cheaper;
    // the index must still serve the search when the planner wants it.
    sqlx::query(
        "INSERT INTO catalog_products (id, slug, name, brand, model, category, condition, summary,
            description, specifications, price_vnd, status, version, created_at, updated_at,
            created_by, updated_by)
         SELECT gen_random_uuid(), 'bulk-' || n, 'Máy pha thử nghiệm ' || n, 'Brand' || (n % 97),
            'M-' || n, 'espresso_machine', 'new', '', '', '[]'::jsonb, NULL, 'draft', 1,
            clock_timestamp(), clock_timestamp(), u.id, u.id
         FROM generate_series(1, 100000) AS n, (SELECT id FROM identity_users LIMIT 1) AS u",
    )
    .execute(&pool)
    .await?;
    sqlx::query("ANALYZE catalog_products")
        .execute(&pool)
        .await?;
    let mut connection = pool.acquire().await?;
    let (chosen, found, elapsed) = timed_search(&mut connection).await?;
    assert_eq!(found, 1);
    println!(
        "planner's choice over 100,000 products: {elapsed:?}, index used: {}",
        chosen.contains("catalog_products_search")
    );
    sqlx::query("SET enable_seqscan = off")
        .execute(&mut *connection)
        .await?;
    let (indexed, found, elapsed) = timed_search(&mut connection).await?;
    assert_eq!(found, 1);
    assert!(
        indexed.contains("catalog_products_search"),
        "the trigram index serves accent-insensitive search: {indexed}"
    );
    println!("trigram index over 100,000 products: {elapsed:?}");
    Ok(())
}
