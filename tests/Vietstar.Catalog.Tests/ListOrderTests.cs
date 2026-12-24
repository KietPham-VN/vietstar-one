using Vietstar.Catalog.Features.CreateProduct;
using Vietstar.Catalog.Features.ListProducts;
using Vietstar.Catalog.Tests.Support;
using Vietstar.Catalog.Views;
using Vietstar.SharedKernel;
using static Vietstar.Catalog.Tests.Support.Fixtures;

namespace Vietstar.Catalog.Tests;

/// <summary>The orders staff ask the product list for (issue #108), over more than two pages.</summary>
public sealed class ListOrderTests
{
    [Fact]
    public async Task Products_sort_by_name_price_and_change_with_missing_prices_last()
    {
        await using var h = await CatalogHost.StartAsync();
        (string Name, long? Price)[] products =
            [("Đầu lọc", 900_000), ("Dây curoa", null), ("Ấm rót", 1_200_000), ("An toàn", 900_000), ("Tay cầm", null), ("Dây curoa", 10_000_000)];
        for (var i = 0; i < products.Length; i++)
        {
            await h.SendAsync<ProductView>(new CreateProduct(Input($"p-{i}00") with { Name = products[i].Name, PriceVnd = products[i].Price }), h.Admin);
        }
        await h.ExecuteAsync("UPDATE catalog_products SET updated_at = '2026-12-01T00:00:00.123456Z' WHERE slug <> 'p-000'");

        async Task<List<ProductSummary>> List(string sort, string search = "")
        {
            var rows = new List<ProductSummary>();
            string? token = null;
            do
            {
                var page = await h.SendAsync<ProductPage>(new ListProducts(2, token, Search: search, Sort: sort), h.Admin);
                rows.AddRange(page.Products);
                token = page.NextCursor;
            }
            while (token is not null);
            Assert.Equal(rows.Count, rows.Select(static p => p.Id).Distinct().Count());
            return rows;
        }

        var byName = await List("name");
        Assert.Equal(["An toàn", "Ấm rót", "Dây curoa", "Dây curoa", "Đầu lọc", "Tay cầm"], byName.Select(static p => p.Name));
        Assert.Equal(byName.Select(static p => p.Id).Reverse(), (await List("-name")).Select(static p => p.Id));
        Assert.Equal([900_000, 900_000, 1_200_000, 10_000_000, null, null], (await List("price")).Select(static p => p.PriceVnd));
        Assert.Equal([10_000_000, 1_200_000, 900_000, 900_000, null, null], (await List("-price")).Select(static p => p.PriceVnd));
        Assert.Equal("Đầu lọc", (await List("updated_at"))[^1].Name);
        Assert.Equal("Đầu lọc", (await List("-updated_at"))[0].Name);
        Assert.Equal(6, (await List("")).Count);
        // Together with a search.
        Assert.Equal([10_000_000, null], (await List("-price", "day curoa")).Select(static p => p.PriceVnd));

        var token = (await h.SendAsync<ProductPage>(new ListProducts(2, Sort: "price"), h.Admin)).NextCursor!;
        Assert.Equal(ErrorCode.InvalidInput, await CodeAsync(() => h.SendAsync<ProductPage>(new ListProducts(2, token), h.Admin)));
        Assert.Equal(ErrorCode.InvalidInput, await CodeAsync(() => h.SendAsync<ProductPage>(new ListProducts(2, token, Sort: "-price"), h.Admin)));
        Assert.Equal(ErrorCode.InvalidInput, await CodeAsync(() => h.SendAsync<ProductPage>(new ListProducts(2, Sort: "slug"), h.Admin)));
    }
}
