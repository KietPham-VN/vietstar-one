using Vietstar.Operations.Inventory;
using Vietstar.Operations.Inventory.Features;
using Vietstar.Operations.Sales;
using Vietstar.Operations.Sales.Features;
using Vietstar.Operations.Shifts;
using Vietstar.Operations.Shifts.Features;
using Vietstar.Operations.Tests.Support;
using Vietstar.SharedKernel;
using static Vietstar.Operations.Tests.ShiftTests;

namespace Vietstar.Operations.Tests;

public sealed class PreparationTests
{
    private static async Task<(Demo Demo, OrderView Order)> OrderOfTwoMediumAsync(OperationsHost h, bool stocked = true)
    {
        var demo = await Demo.BuildAsync(h, stocked: stocked);
        await h.SendAsync<ShiftView>(new OpenShift(demo.Branch.Id, 500_000));
        var order = await h.SendAsync<OrderView>(new CreateOrder(demo.Branch.Id, null));
        order = await h.SendAsync<OrderView>(new AddOrderLine(order.Id, demo.Medium.Id, 2, null));
        return (demo, order);
    }

    [Fact]
    public async Task Starting_preparation_deducts_the_recipe_once_per_ingredient()
    {
        // AC-US-POS-030-01 (quantities; costs arrive with costing), AC-US-POS-030-07 (the order is unpaid), AC-US-POS-022-05.
        await using var h = await OperationsHost.StartAsync();
        var (demo, order) = await OrderOfTwoMediumAsync(h);
        var line = order.Lines[0];

        order = await h.SendAsync<OrderView>(new StartLinePreparation(line.Id));
        Assert.Equal("preparing", order.Lines[0].Status);
        Assert.Equal("preparing", order.FulfillmentStatus);
        Assert.Equal("unpaid", order.PaymentStatus);

        var consumed = new Dictionary<Guid, long>
        {
            [demo.Beans.Id] = -36_000,
            [demo.Milk.Id] = -60_000,
            [demo.Ice.Id] = -300_000,
            [demo.Cup.Id] = -2_000,
        };
        foreach (var (ingredient, quantity) in consumed)
        {
            var page = await h.SendAsync<StockMovementPage>(new ListStockMovements(demo.Branch.Id, ingredient, Type: StockMovementTypes.SaleConsumption));
            var movement = Assert.Single(page.Movements);
            Assert.Equal(quantity, movement.QuantityMilli);
            Assert.Equal((order.Id, line.Id), (movement.SourceId, movement.SourceLineId));
            Assert.Equal(order.Lines[0].RecipeId, movement.RecipeId);
            Assert.Null(movement.UnitCostMicro);
        }
        var balances = await h.SendAsync<IReadOnlyList<StockBalanceView>>(new ListStockBalances(demo.Branch.Id));
        Assert.Equal(4_964_000L, balances.Single(b => b.IngredientId == demo.Beans.Id).QuantityMilli); // 5 kg − 36 g
    }

    [Fact]
    public async Task A_repeated_start_deducts_nothing_more()
    {
        // AC-US-POS-030-02, AC-US-POS-030-03.
        await using var h = await OperationsHost.StartAsync();
        var (_, order) = await OrderOfTwoMediumAsync(h);
        var line = order.Lines[0].Id;

        var first = await h.SendAsync<OrderView>(new StartLinePreparation(line, "start-1"));
        Assert.Equal(first, await h.SendAsync<OrderView>(new StartLinePreparation(line, "start-1")));
        Assert.Equal(ErrorCode.FailedPrecondition, await h.FailureAsync<OrderView>(new StartLinePreparation(line, "start-2")));
        Assert.Equal(4, await h.CountAsync("SELECT count(*) FROM operations_stock_movements WHERE movement_type = 'sale_consumption'"));
    }

    [Fact]
    public async Task Two_baristas_starting_the_same_line_deduct_once()
    {
        // AC-US-POS-030-04.
        await using var h = await OperationsHost.StartAsync();
        var (_, order) = await OrderOfTwoMediumAsync(h);
        var line = order.Lines[0].Id;
        var results = await Task.WhenAll(
            Outcome(() => h.SendAsync<OrderView>(new StartLinePreparation(line, "barista-1"))),
            Outcome(() => h.SendAsync<OrderView>(new StartLinePreparation(line, "barista-2"))));

        Assert.Single(results, r => r is null);
        Assert.Single(results, r => r is ErrorCode.FailedPrecondition or ErrorCode.ConcurrencyConflict);
        Assert.Equal(4, await h.CountAsync("SELECT count(*) FROM operations_stock_movements WHERE movement_type = 'sale_consumption'"));
    }

    [Fact]
    public async Task Preparation_may_take_stock_below_zero()
    {
        // AC-US-POS-030-05 (the alert arrives in 06.4), AC-US-POS-022-03.
        await using var h = await OperationsHost.StartAsync();
        var (demo, order) = await OrderOfTwoMediumAsync(h, stocked: false);
        await h.SendAsync<StockMovementView>(new ReceiveStock(demo.Branch.Id, demo.Beans.Id, 10_000, EnteredUnit.Gram, 0, h.Clock.UtcNow, null, null));
        order = await h.SendAsync<OrderView>(new AddOrderLine(order.Id, demo.Medium.Id, 1, null));

        await h.SendAsync<OrderView>(new StartLinePreparation(order.Lines[1].Id));
        var beans = (await h.SendAsync<IReadOnlyList<StockBalanceView>>(new ListStockBalances(demo.Branch.Id))).Single(b => b.IngredientId == demo.Beans.Id);
        Assert.Equal(-8_000L, beans.QuantityMilli);
        Assert.True(beans.Negative);
    }

    [Fact]
    public async Task A_failed_deduction_leaves_the_line_created_and_stock_unchanged()
    {
        // AC-US-POS-030-10: the movements' insert fails inside the transaction; nothing of the command remains.
        await using var h = await OperationsHost.StartAsync();
        var (_, order) = await OrderOfTwoMediumAsync(h);
        await h.ExecuteAsync(
            """
            CREATE FUNCTION test_fail_consumption() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'disk full'; END $$;
            CREATE TRIGGER test_fail_consumption BEFORE INSERT ON operations_stock_movements
                FOR EACH ROW WHEN (NEW.movement_type = 'sale_consumption') EXECUTE FUNCTION test_fail_consumption();
            """);
        Assert.Equal(ErrorCode.Infrastructure, await h.FailureAsync<OrderView>(new StartLinePreparation(order.Lines[0].Id)));
        Assert.Equal(ErrorCode.Infrastructure, await h.FailureAsync<OrderView>(new MarkLinePrepared(order.Lines[0].Id)));

        Assert.Equal("created", (await h.SendAsync<OrderView>(new GetOrder(order.Id))).Lines[0].Status);
        Assert.Equal(5_000m, await h.ScalarAsync<decimal>("SELECT sum(quantity) FROM operations_stock_balances"));
        Assert.Equal(0, await h.CountAsync("SELECT count(*) FROM audit_records WHERE action IN ('operations.order_line.preparation_started', 'operations.order_line.prepared')"));
    }

    [Fact]
    public async Task A_line_is_prepared_then_served_without_further_stock_changes()
    {
        // AC-US-POS-031-01, AC-US-POS-031-03.
        await using var h = await OperationsHost.StartAsync();
        var (_, order) = await OrderOfTwoMediumAsync(h);
        var line = order.Lines[0].Id;

        Assert.Equal(ErrorCode.FailedPrecondition, await h.FailureAsync<OrderView>(new MarkLineServed(line)));
        await h.SendAsync<OrderView>(new StartLinePreparation(line));
        var prepared = await h.SendAsync<OrderView>(new MarkLinePrepared(line));
        Assert.Equal(("prepared", h.AdminId.Value), (prepared.Lines[0].Status, prepared.Lines[0].PreparedBy));
        var served = await h.SendAsync<OrderView>(new MarkLineServed(line));
        Assert.Equal("served", served.Lines[0].Status);
        Assert.Equal("served", served.FulfillmentStatus);
        Assert.Equal(h.Clock.UtcNow, served.Lines[0].ServedAt);
        Assert.Equal(4, await h.CountAsync("SELECT count(*) FROM operations_stock_movements WHERE movement_type = 'sale_consumption'"));
        Assert.Equal(ErrorCode.FailedPrecondition, await h.FailureAsync<OrderView>(new MarkLineServed(line)));
    }

    [Fact]
    public async Task The_active_orders_list_shows_unfinished_and_unpaid_orders()
    {
        await using var h = await OperationsHost.StartAsync();
        var (demo, order) = await OrderOfTwoMediumAsync(h);
        var active = await h.SendAsync<IReadOnlyList<OrderView>>(new ListActiveOrders(demo.Branch.Id));
        Assert.Equal(order.Id, Assert.Single(active).Id);
    }
}
