using Grpc.Core;
using Vietstar.Operations.Tests.Support;
using Vietstar.Operations.V1;

namespace Vietstar.Operations.Tests;

public sealed partial class TransportTests
{
    [Fact]
    public async Task A_coffee_batch_and_its_two_stock_movements_over_the_wire()
    {
        await using var h = await OperationsHost.StartAsync(realPolicy: true, listen: true);
        var demo = await Demo.BuildAsync(h);
        var (channel, browser) = Connect(h);
        using var _ = channel;
        var admin = Session(h.AdminToken!);
        var stock = new InventoryService.InventoryServiceClient(browser);
        var coffee = (await stock.CreateIngredientAsync(new CreateIngredientRequest
        {
            Name = "Cà phê pha",
            BaseUnit = V1.BaseUnit.Millilitre,
            Kind = V1.IngredientKind.SemiFinished,
        }, admin, cancellationToken: Ct)).Ingredient;
        var command = new RecordCoffeeBatchRequest
        {
            BranchId = demo.Branch.Id.ToString(),
            GroundsId = demo.Beans.Id.ToString(),
            Grounds = new V1.Quantity { Milli = 40_000 },
            BrewedCoffeeId = coffee.Id,
            BrewedCoffee = new V1.Quantity { Milli = 90_000 },
        };

        Assert.Equal(StatusCode.InvalidArgument, await CodeAsync(async () => await stock.RecordCoffeeBatchAsync(command, admin, cancellationToken: Ct)));
        command.IdempotencyKey = "two-shots";
        var batch = (await stock.RecordCoffeeBatchAsync(command, admin, cancellationToken: Ct)).BatchId;
        Assert.NotEmpty(batch);
        Assert.Equal(batch, (await stock.RecordCoffeeBatchAsync(command, admin, cancellationToken: Ct)).BatchId);

        foreach (var (ingredient, type, milli) in new[]
        {
            (command.GroundsId, StockMovementType.BatchConsumption, -40_000L),
            (command.BrewedCoffeeId, StockMovementType.BatchProduction, 90_000L),
        })
        {
            var response = await stock.ListStockMovementsAsync(new ListStockMovementsRequest
            {
                BranchId = command.BranchId,
                IngredientId = ingredient,
                Type = type,
            }, admin, cancellationToken: Ct);
            var movement = Assert.Single(response.Movements);
            Assert.Equal((batch, "coffee_batch", type, milli), (movement.SourceId, movement.SourceType, movement.Type, movement.Quantity.Milli));
        }
    }
}
