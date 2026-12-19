using System.Text.Json;
using Vietstar.Database.Pipeline;
using Vietstar.Operations.Menu;
using Vietstar.Operations.Menu.Features;
using Vietstar.Operations.Sales;
using Vietstar.Operations.Sales.Features;
using Vietstar.Operations.Shifts;
using Vietstar.Operations.Shifts.Features;
using Vietstar.Operations.Tests.Support;
using Vietstar.SharedKernel;

namespace Vietstar.Operations.Tests;

/// <summary>Editing and deactivating the company menu (US-POS-007, BR-POS-014, 020, 021).</summary>
public sealed class MenuEditingTests
{
    [Fact]
    public async Task A_default_price_change_is_audited_before_and_after()
    {
        // AC-US-POS-007-07, AC-US-POS-068-03.
        await using var h = await OperationsHost.StartAsync();
        var demo = await Demo.BuildAsync(h);
        var changed = await h.SendAsync<MenuItemView>(new UpdateMenuItem(demo.Coffee.Id, demo.Coffee.CategoryId, demo.Coffee.Name,
            [new(demo.Medium.Id, "M", 31_000, true), new(demo.Large.Id, "L", 35_000, true)], demo.Coffee.Version));

        Assert.Equal([31_000L, 35_000L], changed.Variants.Select(v => v.Price));
        Assert.Equal(demo.Coffee.Version + 1, changed.Version);
        var detail = await h.ScalarAsync<string>(
            "SELECT detail::text FROM audit_records WHERE action = 'operations.menu_variant.updated' AND resource_id = $1", demo.Medium.Id);
        var price = JsonElement.Parse(detail).GetProperty("price");
        Assert.Equal((29_000L, 31_000L), (price.GetProperty("before").GetInt64(), price.GetProperty("after").GetInt64()));
        Assert.Equal(0, await h.CountAsync("SELECT count(*) FROM audit_records WHERE action = 'operations.menu_variant.updated' AND resource_id = $1", demo.Large.Id));
        Assert.Equal(1, await h.CountAsync("SELECT count(*) FROM audit_records WHERE action = 'operations.menu_item.updated' AND resource_id = $1", demo.Coffee.Id));
    }

    [Fact]
    public async Task A_category_is_not_created_past_the_last_position()
    {
        await using var h = await OperationsHost.StartAsync();
        var tea = await h.SendAsync<MenuCategoryView>(new CreateMenuCategory("Trà"));
        await h.SendAsync<MenuCategoryView>(new UpdateMenuCategory(tea.Id, tea.Name, 1000, tea.Version));

        Assert.Equal(ErrorCode.FailedPrecondition, await h.FailureAsync<MenuCategoryView>(new CreateMenuCategory("Sinh tố")));
        Assert.Equal(1, await h.CountAsync("SELECT count(*) FROM operations_menu_categories"));
    }

    [Fact]
    public async Task An_item_is_renamed_moved_and_given_a_new_size()
    {
        await using var h = await OperationsHost.StartAsync();
        var demo = await Demo.BuildAsync(h);
        var tea = await h.SendAsync<MenuCategoryView>(new CreateMenuCategory("Trà"));
        var changed = await h.SendAsync<MenuItemView>(new UpdateMenuItem(demo.Coffee.Id, tea.Id, "Cà phê sữa đá đặc biệt",
            [new(demo.Medium.Id, "M", 29_000, true), new(demo.Large.Id, "L", 35_000, true), new(null, "XL", 39_000, true)], demo.Coffee.Version));

        Assert.Equal(tea.Id, changed.CategoryId);
        Assert.Equal("Cà phê sữa đá đặc biệt", changed.Name);
        Assert.Equal(["M", "L", "XL"], changed.Variants.Select(v => v.Name));
        Assert.Equal(1, await h.CountAsync("SELECT count(*) FROM audit_records WHERE action = 'operations.menu_variant.added'"));
    }

    [Fact]
    public async Task Two_sizes_or_two_modifiers_swap_names_in_one_edit()
    {
        // The unique name indexes are checked row by row, so a swap goes through temporary names.
        await using var h = await OperationsHost.StartAsync();
        var demo = await Demo.BuildAsync(h);
        var item = await h.SendAsync<MenuItemView>(new UpdateMenuItem(demo.Coffee.Id, demo.Coffee.CategoryId, demo.Coffee.Name,
            [new(demo.Medium.Id, "L", 29_000, true), new(demo.Large.Id, "M", 35_000, true)], demo.Coffee.Version));
        Assert.Equal(["L", "M"], item.Variants.Select(v => v.Name));

        var group = await h.SendAsync<ModifierGroupView>(new CreateModifierGroup("Đá", 0, 1, [new("Ít đá", 0), new("Nhiều đá", 0)]));
        var (little, much) = (group.Modifiers[0], group.Modifiers[1]);
        var swapped = await h.SendAsync<ModifierGroupView>(new UpdateModifierGroup(group.Id, "Đá", 0, 1,
            [new(little.Id, "Nhiều đá", 0, true), new(much.Id, "Ít đá", 0, true)], group.Version));
        Assert.Equal([(little.Id, "Nhiều đá"), (much.Id, "Ít đá")], swapped.Modifiers.Select(m => (m.Id, m.Name)));
        Assert.Equal(2, await h.CountAsync("SELECT count(*) FROM audit_records WHERE action = 'operations.modifier.updated'"));
    }

    [Fact]
    public void A_receipt_stored_before_modifiers_replays_with_empty_lists()
    {
        // A receipt keeps the response shape of its time (AGENTS.md, persistence): fields added since read as empty.
        var item = ReceiptJson.Decode<MenuItemView>(
            """{"id":"0190f1a0-0000-7000-8000-000000000001","categoryId":"0190f1a0-0000-7000-8000-000000000002","name":"Cà phê","active":true,"version":1,"variants":[]}""");
        Assert.Empty(item.ModifierGroupIds);
        Assert.Equal(item, item with { });
        var category = ReceiptJson.Decode<MenuCategoryView>("""{"id":"0190f1a0-0000-7000-8000-000000000002","name":"Cà phê","position":1,"active":true}""");
        Assert.Equal(0, category.Version);
        var line = ReceiptJson.Decode<OrderLineView>(
            """{"id":"0190f1a0-0000-7000-8000-000000000003","lineNo":1,"variantId":"0190f1a0-0000-7000-8000-000000000004","itemName":"Cà phê","variantName":"M","unitPrice":29000,"quantity":1,"amount":29000,"status":"ordered","version":1}""");
        Assert.Empty(line.Modifiers);
    }

    [Fact]
    public async Task Editing_from_an_old_version_or_dropping_a_size_is_refused()
    {
        await using var h = await OperationsHost.StartAsync();
        var demo = await Demo.BuildAsync(h);
        var sizes = new List<VariantChange> { new(demo.Medium.Id, "M", 30_000, true), new(demo.Large.Id, "L", 35_000, true) };
        await h.SendAsync<MenuItemView>(new UpdateMenuItem(demo.Coffee.Id, demo.Coffee.CategoryId, demo.Coffee.Name, sizes, demo.Coffee.Version));

        Assert.Equal(ErrorCode.ConcurrencyConflict, await h.FailureAsync<MenuItemView>(
            new UpdateMenuItem(demo.Coffee.Id, demo.Coffee.CategoryId, demo.Coffee.Name, sizes, demo.Coffee.Version)));
        // Every size stays on the item: a size is deactivated, never removed (BR-POS-020).
        Assert.Equal(ErrorCode.InvalidInput, await h.FailureAsync<MenuItemView>(
            new UpdateMenuItem(demo.Coffee.Id, demo.Coffee.CategoryId, demo.Coffee.Name, [new(demo.Medium.Id, "M", 30_000, true)], demo.Coffee.Version + 1)));
        // At least one size stays active.
        Assert.Equal(ErrorCode.InvalidInput, await h.FailureAsync<MenuItemView>(new UpdateMenuItem(demo.Coffee.Id, demo.Coffee.CategoryId,
            demo.Coffee.Name, [new(demo.Medium.Id, "M", 30_000, false), new(demo.Large.Id, "L", 35_000, false)], demo.Coffee.Version + 1)));
        // AC-US-POS-007-04 on editing.
        Assert.Equal(ErrorCode.InvalidInput, await h.FailureAsync<MenuItemView>(new UpdateMenuItem(demo.Coffee.Id, demo.Coffee.CategoryId,
            demo.Coffee.Name, [new(demo.Medium.Id, "M", -1, true), new(demo.Large.Id, "L", 35_000, true)], demo.Coffee.Version + 1)));
    }

    [Fact]
    public async Task A_deactivated_item_is_not_sold_and_past_lines_keep_it()
    {
        // AC-US-POS-007-03; AC-US-POS-007-05 holds by contract: no request deletes a menu item.
        await using var h = await OperationsHost.StartAsync();
        var demo = await Demo.BuildAsync(h);
        await h.SendAsync<ShiftView>(new OpenShift(demo.Branch.Id, 0));
        var order = await h.SendAsync<OrderView>(new CreateOrder(demo.Branch.Id, null));
        order = await h.SendAsync<OrderView>(new AddOrderLine(order.Id, demo.Medium.Id, 1, null));

        var inactive = await h.SendAsync<MenuItemView>(new SetMenuItemActive(demo.Coffee.Id, false, demo.Coffee.Version));
        Assert.False(inactive.Active);
        Assert.Empty((await h.SendAsync<BranchMenuView>(new GetBranchMenu(demo.Branch.Id))).Categories);
        Assert.Equal(ErrorCode.FailedPrecondition, await h.FailureAsync<OrderView>(new AddOrderLine(order.Id, demo.Medium.Id, 1, null)));
        var past = await h.SendAsync<OrderView>(new GetOrder(order.Id));
        Assert.Equal(demo.Coffee.Name, Assert.Single(past.Lines).ItemName);

        var active = await h.SendAsync<MenuItemView>(new SetMenuItemActive(demo.Coffee.Id, true, inactive.Version));
        Assert.True(active.Active);
        Assert.Single((await h.SendAsync<BranchMenuView>(new GetBranchMenu(demo.Branch.Id))).Categories);
        Assert.Equal(2, await h.CountAsync("SELECT count(*) FROM audit_records WHERE action = 'operations.menu_item.status_changed'"));
    }

    [Fact]
    public async Task A_category_is_renamed_reordered_and_deactivated()
    {
        await using var h = await OperationsHost.StartAsync();
        var demo = await Demo.BuildAsync(h);
        var category = (await h.SendAsync<MenuView>(new GetMenu())).Categories.Single();
        var renamed = await h.SendAsync<MenuCategoryView>(new UpdateMenuCategory(category.Id, "Cà phê Việt", 5, category.Version));
        Assert.Equal(("Cà phê Việt", 5), (renamed.Name, renamed.Position));

        var inactive = await h.SendAsync<MenuCategoryView>(new SetMenuCategoryActive(category.Id, false, renamed.Version));
        Assert.False(inactive.Active);
        Assert.Empty((await h.SendAsync<BranchMenuView>(new GetBranchMenu(demo.Branch.Id))).Categories);
        Assert.Equal(ErrorCode.ConcurrencyConflict, await h.FailureAsync<MenuCategoryView>(new SetMenuCategoryActive(category.Id, true, renamed.Version)));
        await h.SendAsync<MenuCategoryView>(new SetMenuCategoryActive(category.Id, true, inactive.Version));
        Assert.Single((await h.SendAsync<BranchMenuView>(new GetBranchMenu(demo.Branch.Id))).Categories);
    }
}
