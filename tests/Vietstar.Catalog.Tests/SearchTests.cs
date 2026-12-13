using System.Diagnostics;
using Npgsql;
using Vietstar.Catalog.Domain;
using Vietstar.Catalog.Features.CreateProduct;
using Vietstar.Catalog.Features.ListProducts;
using Vietstar.Catalog.Features.ListPublishedProducts;
using Vietstar.Catalog.Tests.Support;
using Vietstar.Catalog.Views;
using Vietstar.SharedKernel;
using static Vietstar.Catalog.Tests.Support.Fixtures;

namespace Vietstar.Catalog.Tests;

/// <summary>Ports of the legacy <c>search.rs</c> tests: accent-insensitive search and its trigram index.</summary>
public sealed class SearchTests(ITestOutputHelper output)
{
    [Fact]
    public async Task search_ignores_case_and_vietnamese_accents()
    {
        await using var h = await CatalogHost.StartAsync();
        (string Slug, string Name, string Brand, string Model, string Category, string Condition)[] products =
        [
            ("ek43", "Máy xay cà phê Mahlkönig", "Mahlkönig", "EK-43", "grinder", "used"),
            ("linea", "Máy pha La Marzocco Linea", "La Marzocco", "Linea PB", "espresso_machine", "new"),
            ("dau-loc", "Đầu lọc nước BWT Bestmax", "BWT", "Bestmax M", "water_treatment", "new"),
            ("tay-cam", "Tay cầm 58_mm 100% thép", "", "", "accessory", "refurbished"),
        ];
        foreach (var p in products)
        {
            var created = await h.SendAsync<ProductView>(new CreateProduct(Input(p.Slug) with
            {
                Name = p.Name,
                Brand = p.Brand,
                Model = p.Model,
                Category = p.Category,
                Condition = p.Condition,
            }), h.Admin);
            await h.TransitionAsync(await h.UploadAsync(created, ""), Transition.Publish);
        }

        async Task<string[]> Search(string query) =>
            [.. (await h.SendAsync<ProductPage>(new ListPublishedProducts(50, Search: query), Actor.Anonymous)).Products.Select(p => p.Slug).Order(StringComparer.Ordinal)];

        Assert.Equal(["ek43"], await Search("may xay"));
        Assert.Equal(["linea"], await Search("MÁY PHA"));
        Assert.Equal(["ek43", "linea"], await Search("may"));
        Assert.Equal(["dau-loc"], await Search("dau loc"));
        Assert.Equal(["dau-loc"], await Search("ĐẦU LỌC"));
        Assert.Equal(["dau-loc"], await Search("đầu"));
        Assert.Equal(["ek43"], await Search("da qua su dung"));
        Assert.Equal(["ek43"], await Search("Đã qua sử dụng"));
        Assert.Equal(["tay-cam"], await Search("tan trang"));
        Assert.Equal(["dau-loc"], await Search("loc nuoc"));
        Assert.Equal(["ek43"], await Search("mahlkonig"));
        Assert.Equal(["ek43"], await Search("ek43"));
        Assert.Equal(["ek43"], await Search("EK-43"));
        Assert.Equal(["linea"], await Search("la marzocco linea"));
        Assert.Equal(["dau-loc"], await Search("bestmax"));
        // Words may come in any order, and every word must match.
        Assert.Equal(["linea"], await Search("linea marzocco"));
        Assert.Empty(await Search("linea grinder-that-is-not-there"));
        // LIKE wildcards are literal.
        Assert.Equal(["tay-cam"], await Search("100%"));
        Assert.Equal(["tay-cam"], await Search("58_mm"));
        Assert.Equal(["tay-cam"], await Search("%"));
        Assert.Equal(["tay-cam"], await Search("_"));
        // Staff search uses the same rules.
        var staff = await h.SendAsync<ProductPage>(new ListProducts(50, Search: "may xay mahlkonig"), h.Admin);
        Assert.Single(staff.Products);
    }

    private const string BulkSearch =
        "SELECT count(*) FROM catalog_products WHERE search_text LIKE catalog_search_normalize('%thử nghiệm 54321%')";

    private static async Task<(string Plan, long Found, TimeSpan Elapsed)> TimedSearchAsync(NpgsqlConnection connection)
    {
        string plan;
        await using (var explain = new NpgsqlCommand("EXPLAIN (FORMAT JSON) " + BulkSearch, connection))
        {
            plan = (await explain.ExecuteScalarAsync(TestContext.Current.CancellationToken))!.ToString()!;
        }
        var started = Stopwatch.StartNew();
        await using var search = new NpgsqlCommand(BulkSearch, connection);
        var found = (long)(await search.ExecuteScalarAsync(TestContext.Current.CancellationToken))!;
        return (plan, found, started.Elapsed);
    }

    [Fact]
    public async Task search_uses_the_trigram_index()
    {
        await using var h = await CatalogHost.StartAsync();
        // 100,000 products. At catalog sizes a sequential scan can be cheaper; the index must still serve the search
        // when the planner wants it.
        await h.ExecuteAsync("""
            INSERT INTO catalog_products (id, slug, name, brand, model, category, condition, summary,
                description, specifications, price_vnd, status, version, created_at, updated_at,
                created_by, updated_by)
            SELECT gen_random_uuid(), 'bulk-' || n, 'Máy pha thử nghiệm ' || n, 'Brand' || (n % 97),
                'M-' || n, 'espresso_machine', 'new', '', '', '[]'::jsonb, NULL, 'draft', 1,
                clock_timestamp(), clock_timestamp(), u.id, u.id
            FROM generate_series(1, 100000) AS n, (SELECT id FROM identity_users LIMIT 1) AS u
            """);
        await h.ExecuteAsync("ANALYZE catalog_products");
        await using var connection = new NpgsqlConnection(h.Database.ConnectionString);
        await connection.OpenAsync(TestContext.Current.CancellationToken);
        var (chosen, found, elapsed) = await TimedSearchAsync(connection);
        Assert.Equal(1, found);
        output.WriteLine($"planner's choice over 100,000 products: {elapsed.TotalMilliseconds:F1} ms, index used: {chosen.Contains("catalog_products_search", StringComparison.Ordinal)}");
        await using (var set = new NpgsqlCommand("SET enable_seqscan = off", connection))
        {
            await set.ExecuteNonQueryAsync(TestContext.Current.CancellationToken);
        }
        var (indexed, foundIndexed, elapsedIndexed) = await TimedSearchAsync(connection);
        Assert.Equal(1, foundIndexed);
        Assert.Contains("catalog_products_search", indexed, StringComparison.Ordinal);
        output.WriteLine($"trigram index over 100,000 products: {elapsedIndexed.TotalMilliseconds:F1} ms");

        // The application's own staff search finds the same product.
        var page = await h.SendAsync<ProductPage>(new ListProducts(10, Search: "thu nghiem 54321"), h.Admin);
        Assert.Equal("bulk-54321", Assert.Single(page.Products).Slug);
    }
}
