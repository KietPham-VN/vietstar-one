using Vietstar.Application;
using Vietstar.Operations.Menu;
using Vietstar.Operations.Menu.Features;
using Vietstar.Operations.Sales;
using Vietstar.Operations.Sales.Features;
using Vietstar.Operations.Shifts;
using Vietstar.Operations.Shifts.Features;
using Vietstar.Operations.Tests.Support;
using Vietstar.SharedKernel;

namespace Vietstar.Operations.Tests;

public sealed class OrderTests
{
    [Fact]
    public async Task A_takeaway_order_gets_a_number_and_a_ticket_in_the_open_shift()
    {
        // AC-US-POS-027-01, AC-US-POS-027-02.
        await using var h = await OperationsHost.StartAsync();
        var demo = await Demo.BuildAsync(h);
        var shift = await h.SendAsync<ShiftView>(new OpenShift(demo.Branch.Id, 500_000));

        var first = await h.SendAsync<OrderView>(new CreateOrder(demo.Branch.Id, null));
        var second = await h.SendAsync<OrderView>(new CreateOrder(demo.Branch.Id, "Áo xanh"));

        Assert.Equal((1L, 1), (first.Number, first.Ticket));
        Assert.Equal((2L, 2), (second.Number, second.Ticket));
        Assert.Equal("takeaway", first.ServiceMode);
        Assert.Equal("unpaid", first.PaymentStatus);
        Assert.Equal("created", first.FulfillmentStatus);
        Assert.Equal(shift.Id, first.ShiftId);
        Assert.Equal(h.AdminId.Value, first.CreatedBy);
        Assert.Null(first.Label);
        Assert.Equal("Áo xanh", second.Label);
        Assert.Equal(1, await h.CountAsync("SELECT count(*) FROM audit_records WHERE action = 'operations.order.created' AND resource_id = $1", first.Id));
    }

    [Fact]
    public async Task Tickets_restart_on_each_business_date_and_numbers_do_not()
    {
        // BR-POS-073, around midnight in Ho Chi Minh City (17:00 UTC).
        await using var h = await OperationsHost.StartAsync();
        var demo = await Demo.BuildAsync(h);
        h.Clock.Set(new DateTimeOffset(2026, 12, 20, 16, 59, 0, TimeSpan.Zero));
        await h.SendAsync<ShiftView>(new OpenShift(demo.Branch.Id, 0));
        var late = await h.SendAsync<OrderView>(new CreateOrder(demo.Branch.Id, null));
        h.Clock.Set(new DateTimeOffset(2026, 12, 20, 17, 1, 0, TimeSpan.Zero));
        var early = await h.SendAsync<OrderView>(new CreateOrder(demo.Branch.Id, null));

        Assert.Equal((new DateOnly(2026, 12, 20), 1L, 1), (late.BusinessDate, late.Number, late.Ticket));
        Assert.Equal((new DateOnly(2026, 12, 21), 2L, 1), (early.BusinessDate, early.Number, early.Ticket));
    }

    [Fact]
    public async Task No_order_without_an_open_shift_the_cashier_takes_part_in()
    {
        // AC-US-POS-027-04, BR-POS-069.
        await using var h = await OperationsHost.StartAsync();
        var demo = await Demo.BuildAsync(h);
        Assert.Equal(ErrorCode.FailedPrecondition, await h.FailureAsync<OrderView>(new CreateOrder(demo.Branch.Id, null)));

        await h.SendAsync<ShiftView>(new OpenShift(demo.Branch.Id, 0));
        var outsider = await h.StaffAsync("not.in.shift", AccessScope.Branch(demo.Branch.Id), OperationsPermissions.OrdersCreate);
        Assert.Equal(ErrorCode.FailedPrecondition, await h.FailureAsync<OrderView>(new CreateOrder(demo.Branch.Id, null), outsider));
    }

    [Fact]
    public async Task A_create_request_repeated_with_its_key_makes_one_order()
    {
        // AC-US-POS-027-08.
        await using var h = await OperationsHost.StartAsync();
        var demo = await Demo.BuildAsync(h);
        await h.SendAsync<ShiftView>(new OpenShift(demo.Branch.Id, 0));
        var first = await h.SendAsync<OrderView>(new CreateOrder(demo.Branch.Id, null, "order-1"));
        var again = await h.SendAsync<OrderView>(new CreateOrder(demo.Branch.Id, null, "order-1"));
        Assert.Equal(first, again);
        Assert.Equal(1, await h.CountAsync("SELECT count(*) FROM operations_orders"));
    }

    [Fact]
    public async Task A_line_stores_the_server_price_and_names_and_updates_the_total()
    {
        // AC-US-POS-028-01 (without modifier), AC-US-POS-028-06, AC-US-POS-010-04 (no client price exists to send).
        await using var h = await OperationsHost.StartAsync();
        var demo = await Demo.BuildAsync(h);
        await h.SendAsync<ShiftView>(new OpenShift(demo.Branch.Id, 0));
        var order = await h.SendAsync<OrderView>(new CreateOrder(demo.Branch.Id, null));

        order = await h.SendAsync<OrderView>(new AddOrderLine(order.Id, demo.Medium.Id, 2, "Ít ngọt"));
        var line = Assert.Single(order.Lines);
        Assert.Equal(($"Cà phê sữa đá Q1", "M", 29_000L, 2, 58_000L, "Ít ngọt", "created"),
            (line.ItemName, line.VariantName, line.UnitPrice, line.Quantity, line.Amount, line.Note, line.Status));
        Assert.Equal(58_000, order.Total);

        order = await h.SendAsync<OrderView>(new AddOrderLine(order.Id, demo.Large.Id, 1, null));
        Assert.Equal(58_000 + 35_000, order.Total);
        Assert.Equal(order.Lines.Sum(l => l.Amount), order.Total);
        Assert.Equal(order, await h.SendAsync<OrderView>(new GetOrder(order.Id)));
    }

    [Fact]
    public async Task An_item_with_one_size_needs_no_size_choice()
    {
        // AC-US-POS-028-02: the one variant is the line's variant; its name is empty.
        await using var h = await OperationsHost.StartAsync();
        var demo = await Demo.BuildAsync(h);
        var category = await h.SendAsync<MenuCategoryView>(new CreateMenuCategory("Bánh"));
        var cake = await h.SendAsync<MenuItemView>(new CreateMenuItem(category.Id, "Bánh bông lan", [new("", 20_000)]));
        await h.SendAsync<Recipes.RecipeView>(new Recipes.Features.PublishRecipe(cake.Variants[0].Id, [new(demo.Cup.Id, 1_000, EnteredUnit.Piece)]));
        await h.SendAsync<BranchMenuView>(new ListBranchMenuItem(demo.Branch.Id, cake.Id));
        await h.SendAsync<ShiftView>(new OpenShift(demo.Branch.Id, 0));
        var order = await h.SendAsync<OrderView>(new CreateOrder(demo.Branch.Id, null));
        order = await h.SendAsync<OrderView>(new AddOrderLine(order.Id, cake.Variants[0].Id, 1, null));
        Assert.Equal(string.Empty, Assert.Single(order.Lines).VariantName);
    }

    [Fact]
    public async Task Invalid_quantities_and_unsellable_variants_are_refused()
    {
        // AC-US-POS-028-03, AC-US-POS-028-04.
        await using var h = await OperationsHost.StartAsync();
        var demo = await Demo.BuildAsync(h);
        var category = await h.SendAsync<MenuCategoryView>(new CreateMenuCategory("Trà"));
        var unlisted = await h.SendAsync<MenuItemView>(new CreateMenuItem(category.Id, "Trà đào", [new("M", 30_000)]));
        await h.SendAsync<ShiftView>(new OpenShift(demo.Branch.Id, 0));
        var order = await h.SendAsync<OrderView>(new CreateOrder(demo.Branch.Id, null));

        foreach (var quantity in new[] { 0, -1, 100 })
        {
            Assert.Equal(ErrorCode.InvalidInput, await h.FailureAsync<OrderView>(new AddOrderLine(order.Id, demo.Medium.Id, quantity, null)));
        }
        Assert.Equal(ErrorCode.FailedPrecondition, await h.FailureAsync<OrderView>(new AddOrderLine(order.Id, unlisted.Variants[0].Id, 1, null)));
        Assert.Empty((await h.SendAsync<OrderView>(new GetOrder(order.Id))).Lines);
    }

    [Fact]
    public async Task Orders_are_reached_only_through_the_branch_they_belong_to()
    {
        // AC-US-POS-005-06 for the order requests of 06.1; ADR 0014, point 5.
        await using var h = await OperationsHost.StartAsync();
        var a = await Demo.BuildAsync(h, code: "QA");
        var b = await Demo.BuildAsync(h, code: "QB");
        await h.SendAsync<ShiftView>(new OpenShift(b.Branch.Id, 0));
        var orderB = await h.SendAsync<OrderView>(new CreateOrder(b.Branch.Id, null));
        var staffA = await h.StaffAsync("staff.a", AccessScope.Branch(a.Branch.Id),
            OperationsPermissions.OrdersRead, OperationsPermissions.OrdersCreate, OperationsPermissions.OrdersPrepare);

        Assert.Equal(ErrorCode.PermissionDenied, await h.FailureAsync<OrderView>(new GetOrder(orderB.Id), staffA));
        Assert.Equal(ErrorCode.PermissionDenied, await h.FailureAsync<OrderView>(new AddOrderLine(orderB.Id, b.Medium.Id, 1, null), staffA));
        Assert.Equal(ErrorCode.PermissionDenied, await h.FailureAsync<OrderView>(new CreateOrder(b.Branch.Id, null), staffA));
        Assert.Equal(ErrorCode.PermissionDenied, await h.FailureAsync<IReadOnlyList<OrderView>>(new ListActiveOrders(b.Branch.Id), staffA));
        // An unknown order looks the same as an order of another branch to a branch user, and NOT_FOUND to a Global holder.
        Assert.Equal(ErrorCode.PermissionDenied, await h.FailureAsync<OrderView>(new GetOrder(Guid.NewGuid()), staffA));
        Assert.Equal(ErrorCode.NotFound, await h.FailureAsync<OrderView>(new GetOrder(Guid.NewGuid())));
    }
}
