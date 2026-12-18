using Vietstar.Application;
using Vietstar.Operations.Inventory;
using Vietstar.Operations.Inventory.Features;
using Vietstar.Operations.Tests.Support;
using Vietstar.SharedKernel;

namespace Vietstar.Operations.Tests;

public sealed class InventoryTests
{
    [Fact]
    public async Task An_ingredient_has_a_base_unit()
    {
        // AC-US-POS-011-01.
        await using var h = await OperationsHost.StartAsync();
        var beans = await h.SendAsync<IngredientView>(new CreateIngredient("Cà phê hạt", BaseUnit.Gram));
        Assert.Equal(BaseUnit.Gram, beans.BaseUnit);
        Assert.Equal(beans, Assert.Single(await h.SendAsync<IReadOnlyList<IngredientView>>(new ListIngredients())));
        Assert.Equal(ErrorCode.Conflict, await h.FailureAsync<IngredientView>(new CreateIngredient("Cà phê hạt", BaseUnit.Millilitre)));
    }

    [Fact]
    public async Task A_receipt_in_kilograms_is_stored_in_grams_with_what_was_entered()
    {
        // AC-US-POS-012-01, AC-US-POS-018-03, AC-US-POS-018-08 (no shift is open).
        await using var h = await OperationsHost.StartAsync();
        var demo = await Demo.BuildAsync(h, listed: false);
        var receivedAt = h.Clock.UtcNow.AddHours(-1);
        var movement = await h.SendAsync<StockMovementView>(new ReceiveStock(
            demo.Branch.Id, demo.Beans.Id, 5_000, EnteredUnit.Kilogram, 250_000_000_000, receivedAt, "PN-001", "Giao sáng"));

        Assert.Equal("receipt", movement.Type);
        Assert.Equal(5_000_000L, movement.QuantityMilli);
        Assert.Equal(5_000_000L, movement.BalanceAfterMilli);
        Assert.Equal(5_000L, movement.EnteredQuantityMilli);
        Assert.Equal(EnteredUnit.Kilogram, movement.EnteredUnit);
        Assert.Equal(250_000_000L, movement.UnitCostMicro); // 250,000 VND/kg stored as 250 VND/g
        Assert.Equal(receivedAt, movement.OccurredAt);
        Assert.Equal(h.AdminId.Value, movement.ActorId);
        Assert.Equal(("PN-001", "Giao sáng"), (movement.Reference, movement.Note));
        Assert.Equal(1, await h.CountAsync("SELECT count(*) FROM audit_records WHERE action = 'operations.stock.received' AND resource_id = $1", movement.Id));
    }

    [Fact]
    public async Task A_tenth_of_a_kilogram_received_three_times_is_exactly_300_grams()
    {
        // AC-US-POS-012-05, through the database.
        await using var h = await OperationsHost.StartAsync();
        var demo = await Demo.BuildAsync(h, listed: false);
        for (var i = 0; i < 3; i++)
        {
            await h.SendAsync<StockMovementView>(new ReceiveStock(demo.Branch.Id, demo.Ice.Id, 100, EnteredUnit.Kilogram, 0, h.Clock.UtcNow, null, null));
        }
        var balance = Assert.Single(await h.SendAsync<IReadOnlyList<StockBalanceView>>(new ListStockBalances(demo.Branch.Id)));
        Assert.Equal(300_000L, balance.QuantityMilli);
        Assert.Equal(300m, await h.ScalarAsync<decimal>("SELECT quantity FROM operations_stock_balances WHERE ingredient_id = $1", demo.Ice.Id));
    }

    [Fact]
    public async Task Invalid_receipts_are_refused()
    {
        // AC-US-POS-018-04.
        await using var h = await OperationsHost.StartAsync();
        var demo = await Demo.BuildAsync(h, listed: false);
        var now = h.Clock.UtcNow;
        ReceiveStock Receive(long quantity = 1_000, EnteredUnit unit = EnteredUnit.Gram, long cost = 0, DateTimeOffset? at = null) =>
            new(demo.Branch.Id, demo.Beans.Id, quantity, unit, cost, at ?? now, null, null);

        Assert.Equal(ErrorCode.InvalidInput, await h.FailureAsync<StockMovementView>(Receive(quantity: 0)));
        Assert.Equal(ErrorCode.InvalidInput, await h.FailureAsync<StockMovementView>(Receive(quantity: -1)));
        Assert.Equal(ErrorCode.InvalidInput, await h.FailureAsync<StockMovementView>(Receive(cost: -1)));
        Assert.Equal(ErrorCode.InvalidInput, await h.FailureAsync<StockMovementView>(Receive(at: now.AddMinutes(10))));
        Assert.Equal(ErrorCode.InvalidInput, await h.FailureAsync<StockMovementView>(Receive(unit: EnteredUnit.Litre)));
        // 1.000001 VND per kilogram would need nine decimals per gram: refused, not rounded (ADR 0013).
        Assert.Equal(ErrorCode.InvalidInput, await h.FailureAsync<StockMovementView>(Receive(unit: EnteredUnit.Kilogram, cost: 1_000_001)));
        Assert.Equal(0, await h.CountAsync("SELECT count(*) FROM operations_stock_movements"));
    }

    [Fact]
    public async Task The_same_receipt_sent_twice_with_one_key_is_one_movement()
    {
        // AC-US-POS-018-06.
        await using var h = await OperationsHost.StartAsync();
        var demo = await Demo.BuildAsync(h, listed: false);
        var at = h.Clock.UtcNow;
        var first = await h.SendAsync<StockMovementView>(new ReceiveStock(demo.Branch.Id, demo.Milk.Id, 1_000_000, EnteredUnit.Millilitre, 90_000_000, at, null, null, "receipt-1"));
        var again = await h.SendAsync<StockMovementView>(new ReceiveStock(demo.Branch.Id, demo.Milk.Id, 1_000_000, EnteredUnit.Millilitre, 90_000_000, at, null, null, "receipt-1"));
        Assert.Equal(first, again);
        Assert.Equal(1, await h.CountAsync("SELECT count(*) FROM operations_stock_movements"));
    }

    [Fact]
    public async Task Movements_are_listed_newest_first_and_sum_to_the_balance()
    {
        // AC-US-POS-022-02, AC-US-POS-022-04.
        await using var h = await OperationsHost.StartAsync();
        var demo = await Demo.BuildAsync(h, listed: false);
        for (var i = 1; i <= 5; i++)
        {
            await h.SendAsync<StockMovementView>(new ReceiveStock(demo.Branch.Id, demo.Beans.Id, i * 1_000, EnteredUnit.Gram, 0, h.Clock.UtcNow, $"PN-{i}", null));
        }
        var page = await h.SendAsync<StockMovementPage>(new ListStockMovements(demo.Branch.Id, demo.Beans.Id, PageSize: 3));
        Assert.Equal(["PN-5", "PN-4", "PN-3"], page.Movements.Select(m => m.Reference));
        var rest = await h.SendAsync<StockMovementPage>(new ListStockMovements(demo.Branch.Id, demo.Beans.Id, PageSize: 3, After: page.Next));
        Assert.Equal(["PN-2", "PN-1"], rest.Movements.Select(m => m.Reference));
        Assert.Null(rest.Next);
        Assert.Empty((await h.SendAsync<StockMovementPage>(new ListStockMovements(demo.Branch.Id, demo.Beans.Id, Type: "sale_consumption"))).Movements);

        var balance = Assert.Single(await h.SendAsync<IReadOnlyList<StockBalanceView>>(new ListStockBalances(demo.Branch.Id)));
        Assert.Equal(15_000L, balance.QuantityMilli);
        Assert.Equal(15m, await h.ScalarAsync<decimal>("SELECT sum(quantity) FROM operations_stock_movements WHERE branch_id = $1 AND ingredient_id = $2", demo.Branch.Id, demo.Beans.Id));
    }

    [Fact]
    public async Task Stock_is_read_and_received_only_at_branches_the_caller_holds()
    {
        await using var h = await OperationsHost.StartAsync();
        var a = await Demo.BuildAsync(h, listed: false, code: "QA");
        var b = await Demo.BuildAsync(h, listed: false, code: "QB");
        var keeper = await h.StaffAsync("keeper.a", AccessScope.Branch(a.Branch.Id), OperationsPermissions.StockReceive, OperationsPermissions.StockRead);
        var now = h.Clock.UtcNow;

        await h.SendAsync<StockMovementView>(new ReceiveStock(a.Branch.Id, a.Beans.Id, 1_000, EnteredUnit.Gram, 0, now, null, null), keeper);
        Assert.Equal(ErrorCode.PermissionDenied, await h.FailureAsync<StockMovementView>(new ReceiveStock(b.Branch.Id, b.Beans.Id, 1_000, EnteredUnit.Gram, 0, now, null, null), keeper));
        Assert.Equal(ErrorCode.PermissionDenied, await h.FailureAsync<IReadOnlyList<StockBalanceView>>(new ListStockBalances(b.Branch.Id), keeper));
        Assert.Equal(ErrorCode.PermissionDenied, await h.FailureAsync<StockMovementPage>(new ListStockMovements(b.Branch.Id, b.Beans.Id), keeper));
        Assert.Single(await h.SendAsync<IReadOnlyList<StockBalanceView>>(new ListStockBalances(a.Branch.Id), keeper));
    }
}
