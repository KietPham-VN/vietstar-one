using Vietstar.Application;
using Vietstar.Operations.Menu;
using Vietstar.Operations.Menu.Features;
using Vietstar.Operations.Payments;
using Vietstar.Operations.Payments.Features;
using Vietstar.Operations.Reporting;
using Vietstar.Operations.Reporting.Features;
using Vietstar.Operations.Sales;
using Vietstar.Operations.Sales.Features;
using Vietstar.Operations.Shifts;
using Vietstar.Operations.Shifts.Features;
using Vietstar.Operations.Tests.Support;
using Vietstar.SharedKernel;

namespace Vietstar.Operations.Tests;

/// <summary>
/// Branch listing, sold-out marks and branch prices, resolved to effective values (US-POS-009, 010; PBD-01, BR-POS-011,
/// 015 to 018).
/// </summary>
public sealed class BranchMenuTests
{
    private static BranchMenuItem Item(BranchMenuView menu) => menu.Categories.Single().Items.Single();

    [Fact]
    public async Task A_branch_price_applies_at_its_branch_only()
    {
        // AC-US-POS-009-02, BR-POS-011.
        await using var h = await OperationsHost.StartAsync();
        var a = await Demo.BuildAsync(h, code: "QA");
        var settings = await h.SendAsync<BranchMenuSettingsView>(new SetBranchVariantPrice(a.Branch.Id, a.Medium.Id, 32_000));
        Assert.Equal((a.Medium.Id, 32_000L), (Assert.Single(settings.Prices).VariantId, settings.Prices[0].Price));

        var b = await h.SendAsync<Branches.BranchView>(new Branches.Features.CreateBranch("QB", "Vietstar QB", "1 Nguyễn Huệ"));
        await h.SendAsync<BranchMenuView>(new ListBranchMenuItem(b.Id, a.Coffee.Id));
        Assert.Equal([32_000L, 35_000L], Item(await h.SendAsync<BranchMenuView>(new GetBranchMenu(a.Branch.Id))).Variants.Select(v => v.Price));
        Assert.Equal([29_000L, 35_000L], Item(await h.SendAsync<BranchMenuView>(new GetBranchMenu(b.Id))).Variants.Select(v => v.Price));

        await h.SendAsync<ShiftView>(new OpenShift(a.Branch.Id, 0));
        await h.SendAsync<ShiftView>(new OpenShift(b.Id, 0));
        var atA = await h.SendAsync<OrderView>(new CreateOrder(a.Branch.Id, null));
        var atB = await h.SendAsync<OrderView>(new CreateOrder(b.Id, null));
        Assert.Equal(32_000, (await h.SendAsync<OrderView>(new AddOrderLine(atA.Id, a.Medium.Id, 1, null))).Total);
        Assert.Equal(29_000, (await h.SendAsync<OrderView>(new AddOrderLine(atB.Id, a.Medium.Id, 1, null))).Total);

        // Removing the branch price returns the variant to the default; the audit trail shows the effective price before and after.
        await h.SendAsync<BranchMenuSettingsView>(new SetBranchVariantPrice(a.Branch.Id, a.Medium.Id, null));
        Assert.Equal([29_000L, 35_000L], Item(await h.SendAsync<BranchMenuView>(new GetBranchMenu(a.Branch.Id))).Variants.Select(v => v.Price));
        Assert.Equal(2, await h.CountAsync(
            "SELECT count(*) FROM audit_records WHERE action = 'operations.branch_menu.price_set' AND branch_id = $1 AND detail ? 'effective'", a.Branch.Id));
    }

    [Fact]
    public async Task A_price_change_leaves_open_lines_and_past_orders_unchanged()
    {
        // AC-US-POS-009-03, 009-04; scenario 19.
        await using var h = await OperationsHost.StartAsync();
        var demo = await Demo.BuildAsync(h);
        await h.SendAsync<ShiftView>(new OpenShift(demo.Branch.Id, 0));
        var paid = await h.SendAsync<OrderView>(new CreateOrder(demo.Branch.Id, null));
        paid = await h.SendAsync<OrderView>(new AddOrderLine(paid.Id, demo.Medium.Id, 1, null));
        var payment = await h.SendAsync<PaymentView>(new CollectCashPayment(paid.Id, 29_000));
        var open = await h.SendAsync<OrderView>(new CreateOrder(demo.Branch.Id, null));
        open = await h.SendAsync<OrderView>(new AddOrderLine(open.Id, demo.Medium.Id, 1, null));
        var figures = await h.SendAsync<DailyFigures>(new GetDailyFigures(demo.Branch.Id, payment.BusinessDate));

        await h.SendAsync<BranchMenuSettingsView>(new SetBranchVariantPrice(demo.Branch.Id, demo.Medium.Id, 32_000));
        open = await h.SendAsync<OrderView>(new AddOrderLine(open.Id, demo.Medium.Id, 1, null));

        Assert.Equal([29_000L, 32_000L], open.Lines.Select(l => l.UnitPrice));
        Assert.Equal(61_000, open.Total);
        var past = await h.SendAsync<OrderView>(new GetOrder(paid.Id));
        Assert.Equal((29_000L, 29_000L), (past.Total, past.Lines.Single().UnitPrice));
        var after = await h.SendAsync<DailyFigures>(new GetDailyFigures(demo.Branch.Id, payment.BusinessDate));
        Assert.Equal((figures.CashCollections, figures.Bookings[0].Total), (after.CashCollections, after.Bookings[0].Total));
    }

    [Fact]
    public async Task A_sold_out_item_is_shown_disabled_and_refused_until_the_mark_is_removed()
    {
        // AC-US-POS-009-05, BR-POS-016.
        await using var h = await OperationsHost.StartAsync();
        var demo = await Demo.BuildAsync(h);
        await h.SendAsync<ShiftView>(new OpenShift(demo.Branch.Id, 0));
        var order = await h.SendAsync<OrderView>(new CreateOrder(demo.Branch.Id, null));

        var settings = await h.SendAsync<BranchMenuSettingsView>(new SetBranchItemSoldOut(demo.Branch.Id, demo.Coffee.Id, true));
        Assert.True(Assert.Single(settings.Items).SoldOut);
        Assert.True(Item(await h.SendAsync<BranchMenuView>(new GetBranchMenu(demo.Branch.Id))).SoldOut);
        Assert.Equal(ErrorCode.FailedPrecondition, await h.FailureAsync<OrderView>(new AddOrderLine(order.Id, demo.Medium.Id, 1, null)));

        await h.SendAsync<BranchMenuSettingsView>(new SetBranchItemSoldOut(demo.Branch.Id, demo.Coffee.Id, false));
        Assert.False(Item(await h.SendAsync<BranchMenuView>(new GetBranchMenu(demo.Branch.Id))).SoldOut);
        Assert.Single((await h.SendAsync<OrderView>(new AddOrderLine(order.Id, demo.Medium.Id, 1, null))).Lines);
        // Only a listed item can be marked.
        var unlisted = await Demo.BuildAsync(h, listed: false, code: "Q2");
        Assert.Equal(ErrorCode.FailedPrecondition, await h.FailureAsync<BranchMenuSettingsView>(new SetBranchItemSoldOut(demo.Branch.Id, unlisted.Coffee.Id, true)));
    }

    [Fact]
    public async Task A_sold_out_modifier_is_shown_disabled_and_refused()
    {
        // BR-POS-019: a modifier may be unavailable at a branch.
        await using var h = await OperationsHost.StartAsync();
        var demo = await Demo.BuildAsync(h);
        var toppings = await h.SendAsync<ModifierGroupView>(new CreateModifierGroup("Topping", 0, 2, [new("Trân châu", 7_000)]));
        await h.SendAsync<MenuItemView>(new SetItemModifierGroups(demo.Coffee.Id, [toppings.Id], demo.Coffee.Version));
        await h.SendAsync<ShiftView>(new OpenShift(demo.Branch.Id, 0));
        var order = await h.SendAsync<OrderView>(new CreateOrder(demo.Branch.Id, null));
        var pearls = toppings.Modifiers[0].Id;

        var settings = await h.SendAsync<BranchMenuSettingsView>(new SetBranchModifierSoldOut(demo.Branch.Id, pearls, true));
        Assert.Equal([pearls], settings.SoldOutModifiers);
        Assert.True(Item(await h.SendAsync<BranchMenuView>(new GetBranchMenu(demo.Branch.Id))).ModifierGroups[0].Modifiers[0].SoldOut);
        Assert.Equal(ErrorCode.FailedPrecondition, await h.FailureAsync<OrderView>(new AddOrderLine(order.Id, demo.Medium.Id, 1, null, Modifiers: [pearls])));
        await h.SendAsync<BranchMenuSettingsView>(new SetBranchModifierSoldOut(demo.Branch.Id, pearls, false));
        Assert.Single((await h.SendAsync<OrderView>(new AddOrderLine(order.Id, demo.Medium.Id, 1, null, Modifiers: [pearls]))).Lines);
    }

    [Fact]
    public async Task An_item_removed_from_the_list_is_refused_from_a_stale_screen()
    {
        // AC-US-POS-010-03.
        await using var h = await OperationsHost.StartAsync();
        var demo = await Demo.BuildAsync(h);
        await h.SendAsync<ShiftView>(new OpenShift(demo.Branch.Id, 0));
        var order = await h.SendAsync<OrderView>(new CreateOrder(demo.Branch.Id, null));

        var settings = await h.SendAsync<BranchMenuSettingsView>(new UnlistBranchMenuItem(demo.Branch.Id, demo.Coffee.Id));
        Assert.Empty(settings.Items);
        Assert.Empty((await h.SendAsync<BranchMenuView>(new GetBranchMenu(demo.Branch.Id))).Categories);
        Assert.Equal(ErrorCode.FailedPrecondition, await h.FailureAsync<OrderView>(new AddOrderLine(order.Id, demo.Medium.Id, 1, null)));
        // Relisting keeps the branch's prices (implementation plan 06.3, section 3, point 5).
        await h.SendAsync<BranchMenuSettingsView>(new SetBranchVariantPrice(demo.Branch.Id, demo.Medium.Id, 30_000));
        await h.SendAsync<BranchMenuView>(new ListBranchMenuItem(demo.Branch.Id, demo.Coffee.Id));
        Assert.Equal(30_000, Item(await h.SendAsync<BranchMenuView>(new GetBranchMenu(demo.Branch.Id))).Variants[0].Price);
    }

    [Fact]
    public async Task Branch_values_are_validated()
    {
        await using var h = await OperationsHost.StartAsync();
        var demo = await Demo.BuildAsync(h);
        Assert.Equal(ErrorCode.InvalidInput, await h.FailureAsync<BranchMenuSettingsView>(new SetBranchVariantPrice(demo.Branch.Id, demo.Medium.Id, -1)));
        Assert.Equal(ErrorCode.NotFound, await h.FailureAsync<BranchMenuSettingsView>(new SetBranchVariantPrice(demo.Branch.Id, Guid.NewGuid(), 1)));
        Assert.Equal(ErrorCode.NotFound, await h.FailureAsync<BranchMenuSettingsView>(new SetBranchModifierSoldOut(demo.Branch.Id, Guid.NewGuid(), true)));
        Assert.Equal(ErrorCode.FailedPrecondition, await h.FailureAsync<BranchMenuSettingsView>(new UnlistBranchMenuItem(demo.Branch.Id, Guid.NewGuid())));
    }

    [Fact]
    public async Task A_manager_of_one_branch_cannot_set_another_branch_s_values()
    {
        // AC-US-POS-009-06.
        await using var h = await OperationsHost.StartAsync();
        var a = await Demo.BuildAsync(h, code: "QA");
        var b = await Demo.BuildAsync(h, code: "QB");
        var managerA = await h.StaffAsync("manager.a", AccessScope.Branch(a.Branch.Id), OperationsPermissions.BranchMenuManage, OperationsPermissions.MenuRead);

        await h.SendAsync<BranchMenuSettingsView>(new SetBranchVariantPrice(a.Branch.Id, a.Medium.Id, 31_000), managerA);
        Assert.Equal(ErrorCode.PermissionDenied, await h.FailureAsync<BranchMenuSettingsView>(new SetBranchVariantPrice(b.Branch.Id, b.Medium.Id, 31_000), managerA));
        Assert.Equal(ErrorCode.PermissionDenied, await h.FailureAsync<BranchMenuSettingsView>(new SetBranchItemSoldOut(b.Branch.Id, b.Coffee.Id, true), managerA));
        Assert.Equal(ErrorCode.PermissionDenied, await h.FailureAsync<BranchMenuSettingsView>(new GetBranchMenuSettings(b.Branch.Id), managerA));
        Assert.Single((await h.SendAsync<BranchMenuSettingsView>(new GetBranchMenuSettings(a.Branch.Id), managerA)).Prices);
        Assert.Empty((await h.SendAsync<BranchMenuSettingsView>(new GetBranchMenuSettings(b.Branch.Id))).Prices);
    }
}
