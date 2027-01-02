using Vietstar.Operations.Inventory;
using Vietstar.Operations.Inventory.Features;
using Vietstar.Operations.Recipes;
using Vietstar.Operations.Recipes.Features;
using Vietstar.Operations.Sales;
using Vietstar.Operations.Sales.Features;
using Vietstar.Operations.Shifts;
using Vietstar.Operations.Shifts.Features;
using Vietstar.Operations.Tests.Support;
using Vietstar.SharedKernel;
using static Vietstar.Operations.Tests.ShiftTests;

namespace Vietstar.Operations.Tests;

public sealed class CoffeeBatchTests
{
    [Fact]
    public async Task Coffee_batch_posts_once_and_direct_completion_consumes_only_the_brewed_coffee()
    {
        await using var h = await OperationsHost.StartAsync();
        var demo = await Demo.BuildAsync(h, stocked: true);
        var branch = demo.Branch.Id;
        var grounds = demo.Beans.Id;
        var coffee = await h.SendAsync<IngredientView>(new CreateIngredient("Cà phê pha", BaseUnit.Millilitre, Kind: IngredientKind.SemiFinished));
        var batch = new RecordCoffeeBatch(branch, grounds, 40_000, coffee.Id, 90_000, "two-shots");

        Assert.Equal(ErrorCode.InvalidInput, await h.FailureAsync<Guid>(batch with { BrewedCoffeeId = demo.Milk.Id }));
        var ids = await Task.WhenAll(h.SendAsync<Guid>(batch), h.SendAsync<Guid>(batch));
        Assert.Equal(ids[0], ids[1]);
        var output = Assert.Single((await h.SendAsync<StockMovementPage>(
            new ListStockMovements(branch, coffee.Id, Type: StockMovementTypes.BatchProduction))).Movements);
        var input = Assert.Single((await h.SendAsync<StockMovementPage>(
            new ListStockMovements(branch, grounds, Type: StockMovementTypes.BatchConsumption))).Movements);
        Assert.Equal((ids[0], 90_000L), (output.SourceId, output.QuantityMilli));
        Assert.Equal((ids[0], -40_000L), (input.SourceId, input.QuantityMilli));

        await h.SendAsync<RecipeView>(new PublishBranchRecipe(branch, RecipeSubject.Variant(demo.Medium.Id),
            [new(coffee.Id, 30_000, EnteredUnit.Millilitre)]));
        await h.SendAsync<ShiftView>(new OpenShift(branch, 0));
        var order = await h.SendAsync<OrderView>(new CreateOrder(branch, null));
        order = await h.SendAsync<OrderView>(new AddOrderLine(order.Id, demo.Medium.Id, 3, null));
        var line = Assert.Single(order.Lines).Id;
        var finish = new MarkLinePrepared(line, "complete");
        var results = await Task.WhenAll(
            Outcome(() => h.SendAsync<OrderView>(finish)),
            Outcome(() => h.SendAsync<OrderView>(new MarkLinePrepared(line, "another-barista"))));
        Assert.Single(results, r => r is null);
        Assert.Single(results, r => r is ErrorCode.FailedPrecondition or ErrorCode.ConcurrencyConflict);
        var prepared = await h.SendAsync<OrderView>(new GetOrder(order.Id));
        Assert.Equal("prepared", Assert.Single(prepared.Lines).Status);
        Assert.Equal("unpaid", prepared.PaymentStatus);
        Assert.Single((await h.SendAsync<StockMovementPage>(
            new ListStockMovements(branch, coffee.Id, Type: StockMovementTypes.SaleConsumption))).Movements,
            m => m.QuantityMilli == -90_000);
        var balances = await h.SendAsync<IReadOnlyList<StockBalanceView>>(new ListStockBalances(branch));
        Assert.Equal(0, balances.Single(b => b.IngredientId == coffee.Id).QuantityMilli);
        Assert.Equal(4_960_000, balances.Single(b => b.IngredientId == grounds).QuantityMilli);
    }
}
