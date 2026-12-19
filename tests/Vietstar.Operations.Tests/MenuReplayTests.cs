using Mediator;
using Vietstar.Operations.Branches;
using Vietstar.Operations.Branches.Features;
using Vietstar.Operations.Menu;
using Vietstar.Operations.Menu.Features;
using Vietstar.Operations.Sales;
using Vietstar.Operations.Sales.Features;
using Vietstar.Operations.Shifts;
using Vietstar.Operations.Shifts.Features;
using Vietstar.Operations.Tests.Support;
using Vietstar.SharedKernel;

namespace Vietstar.Operations.Tests;

/// <summary>
/// Every command of increment 06.3 replays: the same key and inputs return the first response and change nothing, audit
/// included (implementation roadmap, section 13).
/// </summary>
public sealed class MenuReplayTests
{
    private static async Task<T> ReplayAsync<T>(OperationsHost h, IMessage request)
    {
        var first = await h.SendAsync<T>(request);
        var audits = await h.CountAsync("SELECT count(*) FROM audit_records");
        Assert.Equal(first, await h.SendAsync<T>(request));
        Assert.Equal(audits, await h.CountAsync("SELECT count(*) FROM audit_records"));
        return first;
    }

    [Fact]
    public async Task Company_menu_commands_replay()
    {
        await using var h = await OperationsHost.StartAsync();
        var demo = await Demo.BuildAsync(h);
        var category = await ReplayAsync<MenuCategoryView>(h, new UpdateMenuCategory(demo.Coffee.CategoryId, "Cà phê Việt", 2, 1, "category-1"));
        await ReplayAsync<MenuCategoryView>(h, new SetMenuCategoryActive(category.Id, false, category.Version, "category-2"));
        var item = await ReplayAsync<MenuItemView>(h, new UpdateMenuItem(demo.Coffee.Id, category.Id, demo.Coffee.Name,
            [new(demo.Medium.Id, "M", 30_000, true), new(demo.Large.Id, "L", 36_000, true)], demo.Coffee.Version, "item-1"));
        item = await ReplayAsync<MenuItemView>(h, new SetMenuItemActive(item.Id, false, item.Version, "item-2"));
        var group = await ReplayAsync<ModifierGroupView>(h, new CreateModifierGroup("Topping", 0, 2, [new("Trân châu", 7_000)], "group-1"));
        group = await ReplayAsync<ModifierGroupView>(h, new UpdateModifierGroup(group.Id, "Topping", 0, 2,
            [new(group.Modifiers[0].Id, "Trân châu", 8_000, true), new(null, "Thạch", 5_000, true)], group.Version, "group-2"));
        await ReplayAsync<ModifierGroupView>(h, new SetModifierGroupActive(group.Id, false, group.Version, "group-3"));
        await ReplayAsync<MenuItemView>(h, new SetItemModifierGroups(item.Id, [group.Id], item.Version, "item-3"));
        // The same key with other inputs is refused.
        Assert.Equal(ErrorCode.Conflict, await h.FailureAsync<ModifierGroupView>(new CreateModifierGroup("Đá", 1, 1, [new("Ít đá", 0)], "group-1")));
    }

    [Fact]
    public async Task Branch_menu_table_and_line_commands_replay()
    {
        await using var h = await OperationsHost.StartAsync();
        var demo = await Demo.BuildAsync(h);
        var group = await h.SendAsync<ModifierGroupView>(new CreateModifierGroup("Topping", 0, 2, [new("Trân châu", 7_000)]));
        await h.SendAsync<MenuItemView>(new SetItemModifierGroups(demo.Coffee.Id, [group.Id], demo.Coffee.Version));
        var pearls = group.Modifiers[0].Id;
        await ReplayAsync<BranchMenuSettingsView>(h, new SetBranchVariantPrice(demo.Branch.Id, demo.Medium.Id, 31_000, "price-1"));
        await ReplayAsync<BranchMenuSettingsView>(h, new SetBranchModifierSoldOut(demo.Branch.Id, pearls, true, "modifier-1"));
        await ReplayAsync<BranchMenuSettingsView>(h, new SetBranchModifierSoldOut(demo.Branch.Id, pearls, false, "modifier-2"));
        await h.SendAsync<ShiftView>(new OpenShift(demo.Branch.Id, 0));
        var order = await h.SendAsync<OrderView>(new CreateOrder(demo.Branch.Id, null));
        order = await ReplayAsync<OrderView>(h, new AddOrderLine(order.Id, demo.Medium.Id, 2, null, "line-1", [pearls]));
        Assert.Equal((38_000L, 76_000L), (order.Lines.Single().UnitPrice, order.Total));
        await ReplayAsync<BranchMenuSettingsView>(h, new SetBranchItemSoldOut(demo.Branch.Id, demo.Coffee.Id, true, "sold-out-1"));
        await ReplayAsync<BranchMenuSettingsView>(h, new UnlistBranchMenuItem(demo.Branch.Id, demo.Coffee.Id, "unlist-1"));
        var table = await ReplayAsync<TableView>(h, new CreateTable(demo.Branch.Id, "B1", "table-1"));
        table = await ReplayAsync<TableView>(h, new UpdateTable(table.Id, "B2", table.Version, "table-2"));
        await ReplayAsync<TableView>(h, new SetTableActive(table.Id, false, table.Version, "table-3"));
    }
}
