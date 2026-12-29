using System.Text.Json;
using Vietstar.Operations.Inventory;
using Vietstar.Operations.Inventory.Features;
using Vietstar.Operations.Reporting;
using Vietstar.Operations.Reporting.Features;
using Vietstar.Operations.Tests.Support;

namespace Vietstar.Operations.Tests;

/// <summary>
/// Money and stock on whole made-up days instead of one chosen example: whatever was sold, paid, prepared and served,
/// the figures and balances are those computed from the plan.
/// </summary>
public sealed class SyntheticDayTests
{
    private static readonly DateOnly Today = new(2026, 12, 20);

    [Fact]
    public void A_seed_names_one_day_and_the_seeds_cover_every_state()
    {
        Assert.Equal(JsonSerializer.Serialize(SyntheticDay.Create(1)), JsonSerializer.Serialize(SyntheticDay.Create(1)));
        Assert.NotEqual(JsonSerializer.Serialize(SyntheticDay.Create(1)), JsonSerializer.Serialize(SyntheticDay.Create(2) with { Seed = 1 }));
        SyntheticOrder[] orders = [.. Seeds.SelectMany(static seed => SyntheticDay.Create(seed.Data).Orders)];
        foreach (var progress in Enum.GetValues<Progress>())
        {
            Assert.Contains(orders, o => o.Paid && o.Lines.Any(l => l.Progress == progress && l.Modifiers.Count > 0));
            Assert.Contains(orders, o => !o.Paid && o.Lines.Any(l => l.Progress == progress));
        }
    }

    public static TheoryData<int> Seeds => [1, 2, 3, 4];

    [Theory]
    [MemberData(nameof(Seeds))]
    public async Task Figures_and_balances_follow_the_plan(int seed)
    {
        await using var h = await OperationsHost.StartAsync();
        var day = SyntheticDay.Create(seed);
        var (branch, ingredients) = await day.RunAsync(h);

        var figures = await h.SendAsync<DailyFigures>(new GetDailyFigures(branch, Today));
        var lines = day.Orders.SelectMany(static order => order.Lines.Select(line => (order.Paid, Line: line))).ToArray();
        Assert.Equal((day.Orders.Count, day.Orders.Sum(day.Total)), (figures.OrdersBooked, figures.BookedValue));
        Assert.Equal(day.Orders.Where(static o => o.Paid).Sum(day.Total), figures.CashCollections);
        Assert.Equal(day.OpeningCash + figures.CashCollections, figures.ExpectedDrawerCash);
        Assert.Equal(Sum(static l => l.Line.Progress == Progress.Served), figures.GrossSales);
        Assert.Equal(Sum(static l => l.Paid && l.Line.Progress != Progress.Served), figures.PrepaymentsNotServed);
        Assert.Equal(Sum(static l => !l.Paid && l.Line.Progress == Progress.Served), figures.UnpaidServedSales);

        var balances = await h.SendAsync<IReadOnlyList<StockBalanceView>>(new ListStockBalances(branch));
        Assert.Equal(
            Enumerable.Range(0, ingredients.Count).Select(day.Balance),
            ingredients.Select(id => balances.Single(b => b.IngredientId == id).QuantityMilli));
        // The balance is kept beside the movements: both say the same.
        Assert.Equal(0, await h.CountAsync(
            """
            SELECT count(*) FROM operations_stock_balances b
            WHERE b.quantity IS DISTINCT FROM (SELECT sum(m.quantity) FROM operations_stock_movements m WHERE m.branch_id = b.branch_id AND m.ingredient_id = b.ingredient_id)
            """));

        long Sum(Func<(bool Paid, SyntheticLine Line), bool> which) => lines.Where(which).Sum(l => day.Amount(l.Line));
    }
}
