using Vietstar.Operations.Inventory;
using Vietstar.Operations.Inventory.Features;
using Vietstar.Operations.Tests.Support;
using Vietstar.SharedKernel;

namespace Vietstar.Operations.Tests;

/// <summary>Pack units and exact conversion of received quantities (US-POS-012, BR-POS-025).</summary>
public sealed class PackUnitTests
{
    private static async Task<(Demo Demo, IngredientView Straw, PackUnitView Box)> StrawsAsync(OperationsHost h)
    {
        var demo = await Demo.BuildAsync(h, listed: false);
        var straw = await h.SendAsync<IngredientView>(new CreateIngredient("Ống hút", BaseUnit.Piece));
        straw = await h.SendAsync<IngredientView>(new SetIngredientPackUnits(straw.Id, [new(null, "Hộp", 50_000)], straw.Version));
        return (demo, straw, Assert.Single(straw.PackUnits));
    }

    [Fact]
    public async Task A_receipt_in_a_pack_unit_adds_its_base_quantity_and_keeps_the_factor()
    {
        // AC-US-POS-012-02 and 012-04.
        await using var h = await OperationsHost.StartAsync();
        var (demo, straw, box) = await StrawsAsync(h);
        Assert.Equal(("Hộp", 50_000L, true), (box.Name, box.FactorMilli, box.Active));

        var first = await h.SendAsync<StockMovementView>(new ReceiveStock(demo.Branch.Id, straw.Id, 3_000, EnteredUnit.Piece, 25_000_000_000,
            h.Clock.UtcNow, "PN-1", null, PackUnitId: box.Id));
        Assert.Equal(150_000, first.QuantityMilli);
        Assert.Equal((3_000L, (EnteredUnit?)null, box.Id, 50_000L), (first.EnteredQuantityMilli, first.EnteredUnit, first.PackUnitId, first.PackFactorMilli));
        // 25,000 VND a box is 500 VND a straw.
        Assert.Equal(500_000_000, first.UnitCostMicro);

        straw = await h.SendAsync<IngredientView>(new SetIngredientPackUnits(straw.Id, [new(box.Id, "Hộp", 100_000)], straw.Version));
        Assert.Equal(100_000, straw.PackUnits.Single().FactorMilli);
        var second = await h.SendAsync<StockMovementView>(new ReceiveStock(demo.Branch.Id, straw.Id, 1_000, EnteredUnit.Piece, 0,
            h.Clock.UtcNow, null, null, PackUnitId: box.Id));
        Assert.Equal((100_000L, 250_000L), (second.QuantityMilli, second.BalanceAfterMilli));

        var history = await h.SendAsync<StockMovementPage>(new ListStockMovements(demo.Branch.Id, straw.Id));
        var earlier = history.Movements.Single(m => m.Id == first.Id);
        Assert.Equal((150_000L, 50_000L), (earlier.QuantityMilli, earlier.PackFactorMilli));
        Assert.Equal(2, await h.CountAsync(
            "SELECT count(*) FROM audit_records WHERE action = 'operations.ingredient.pack_units_set' AND resource_id = $1", straw.Id));
    }

    [Fact]
    public async Task Two_pack_units_swap_names_in_one_save()
    {
        // The unique name index is checked row by row: the swap is staged, and the final names must still differ.
        await using var h = await OperationsHost.StartAsync();
        var (_, straw, box) = await StrawsAsync(h);
        straw = await h.SendAsync<IngredientView>(new SetIngredientPackUnits(straw.Id, [new(box.Id, "Hộp", 50_000), new(null, "Gói", 10_000)], straw.Version));
        var bag = straw.PackUnits.Single(u => u.Name == "Gói");

        straw = await h.SendAsync<IngredientView>(new SetIngredientPackUnits(straw.Id, [new(box.Id, "Gói", 50_000), new(bag.Id, "Hộp", 10_000)], straw.Version));
        Assert.Equal([(box.Id, "Gói"), (bag.Id, "Hộp")], straw.PackUnits.Select(u => (u.Id, u.Name)).OrderBy(u => u.Name, StringComparer.Ordinal));
        Assert.Equal(ErrorCode.InvalidInput, await h.FailureAsync<IngredientView>(
            new SetIngredientPackUnits(straw.Id, [new(box.Id, "Hộp", 50_000), new(bag.Id, "Hộp", 10_000)], straw.Version)));
    }

    [Fact]
    public async Task Standard_units_convert_exactly()
    {
        // AC-US-POS-012-01, 012-03 and 012-05.
        await using var h = await OperationsHost.StartAsync();
        var demo = await Demo.BuildAsync(h, listed: false);
        var kilo = await h.SendAsync<StockMovementView>(new ReceiveStock(demo.Branch.Id, demo.Beans.Id, 5_000, EnteredUnit.Kilogram, 0, h.Clock.UtcNow, null, null));
        Assert.Equal((5_000_000L, 5_000L, (EnteredUnit?)EnteredUnit.Kilogram, (Guid?)null), (kilo.QuantityMilli, kilo.EnteredQuantityMilli, kilo.EnteredUnit, kilo.PackUnitId));
        Assert.Equal(ErrorCode.InvalidInput,
            await h.FailureAsync<StockMovementView>(new ReceiveStock(demo.Branch.Id, demo.Beans.Id, 5_000, EnteredUnit.Millilitre, 0, h.Clock.UtcNow, null, null)));
        for (var i = 0; i < 3; i++)
        {
            await h.SendAsync<StockMovementView>(new ReceiveStock(demo.Branch.Id, demo.Ice.Id, 100, EnteredUnit.Kilogram, 0, h.Clock.UtcNow, null, null));
        }
        var balances = await h.SendAsync<IReadOnlyList<StockBalanceView>>(new ListStockBalances(demo.Branch.Id));
        Assert.Equal(300_000, balances.Single(b => b.IngredientId == demo.Ice.Id).QuantityMilli);
    }

    [Fact]
    public async Task Invalid_pack_units_and_pack_receipts_are_refused()
    {
        // AC-US-POS-012-06.
        await using var h = await OperationsHost.StartAsync();
        var (demo, straw, box) = await StrawsAsync(h);
        Assert.Equal(ErrorCode.InvalidInput, await h.FailureAsync<IngredientView>(new SetIngredientPackUnits(straw.Id, [new(box.Id, "Hộp", 0)], straw.Version)));
        Assert.Equal(ErrorCode.InvalidInput, await h.FailureAsync<IngredientView>(new SetIngredientPackUnits(straw.Id, [new(box.Id, "Hộp", -1_000)], straw.Version)));
        // Every existing pack unit is sent; names are distinct.
        Assert.Equal(ErrorCode.InvalidInput, await h.FailureAsync<IngredientView>(new SetIngredientPackUnits(straw.Id, [new(null, "Thùng", 1_000_000)], straw.Version)));
        Assert.Equal(ErrorCode.InvalidInput,
            await h.FailureAsync<IngredientView>(new SetIngredientPackUnits(straw.Id, [new(box.Id, "Hộp", 50_000), new(null, "Hộp", 60_000)], straw.Version)));
        Assert.Equal(ErrorCode.ConcurrencyConflict,
            await h.FailureAsync<IngredientView>(new SetIngredientPackUnits(straw.Id, [new(box.Id, "Hộp", 60_000)], straw.Version - 1)));

        // A pack of 0.333 g: 0.5 of it would be 0.1665 g, more than three decimals.
        var sugar = await h.SendAsync<IngredientView>(new CreateIngredient("Đường gói", BaseUnit.Gram));
        sugar = await h.SendAsync<IngredientView>(new SetIngredientPackUnits(sugar.Id, [new(null, "Gói", 333)], sugar.Version));
        Assert.Equal(ErrorCode.InvalidInput, await h.FailureAsync<StockMovementView>(new ReceiveStock(demo.Branch.Id, sugar.Id, 500, EnteredUnit.Gram, 0,
            h.Clock.UtcNow, null, null, PackUnitId: sugar.PackUnits[0].Id)));
        // Another ingredient's pack unit, an inactive one, or a unit other than the base unit.
        Assert.Equal(ErrorCode.InvalidInput, await h.FailureAsync<StockMovementView>(new ReceiveStock(demo.Branch.Id, demo.Cup.Id, 1_000, EnteredUnit.Piece, 0,
            h.Clock.UtcNow, null, null, PackUnitId: box.Id)));
        Assert.Equal(ErrorCode.InvalidInput, await h.FailureAsync<StockMovementView>(new ReceiveStock(demo.Branch.Id, demo.Beans.Id, 1_000, EnteredUnit.Kilogram, 0,
            h.Clock.UtcNow, null, null, PackUnitId: sugar.PackUnits[0].Id)));
        straw = await h.SendAsync<IngredientView>(new SetIngredientPackUnits(straw.Id, [new(box.Id, "Hộp", 50_000, false)], straw.Version));
        Assert.False(straw.PackUnits.Single().Active);
        Assert.Equal(ErrorCode.InvalidInput, await h.FailureAsync<StockMovementView>(new ReceiveStock(demo.Branch.Id, straw.Id, 1_000, EnteredUnit.Piece, 0,
            h.Clock.UtcNow, null, null, PackUnitId: box.Id)));
    }

    [Fact]
    public async Task A_receipt_without_a_pack_unit_keeps_its_canonical_form()
    {
        // Receipts stored before 06.3 keep their fingerprints (AGENTS.md, persistence).
        var receipt = new ReceiveStock(Guid.Parse("018f0000-0000-7000-8000-000000000001"), Guid.Parse("018f0000-0000-7000-8000-000000000002"),
            5_000, EnteredUnit.Kilogram, 0, DateTimeOffset.UnixEpoch, null, null);
        Assert.Equal(
            "[\"018f0000-0000-7000-8000-000000000001\",\"018f0000-0000-7000-8000-000000000002\",5000,\"kg\",0,0,\"\",\"\"]",
            global::System.Text.Encoding.UTF8.GetString(receipt.CanonicalRequest()));
        Assert.Equal("[\"Cà phê hạt\",\"g\"]", global::System.Text.Encoding.UTF8.GetString(new CreateIngredient("Cà phê hạt", BaseUnit.Gram).CanonicalRequest()));
        await Task.CompletedTask;
    }
}
