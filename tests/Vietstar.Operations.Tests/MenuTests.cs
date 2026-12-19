using Vietstar.Application;
using Vietstar.Operations.Menu;
using Vietstar.Operations.Menu.Features;
using Vietstar.Operations.Tests.Support;
using Vietstar.SharedKernel;

namespace Vietstar.Operations.Tests;

public sealed class MenuTests
{
    [Fact]
    public async Task An_item_has_its_sizes_and_default_prices()
    {
        // AC-US-POS-007-01.
        await using var h = await OperationsHost.StartAsync();
        var category = await h.SendAsync<MenuCategoryView>(new CreateMenuCategory("Cà phê"));
        var item = await h.SendAsync<MenuItemView>(new CreateMenuItem(category.Id, "Cà phê sữa đá", [new("M", 29_000), new("L", 35_000)]));

        Assert.Equal(["M", "L"], item.Variants.Select(v => v.Name));
        Assert.Equal([29_000L, 35_000L], item.Variants.Select(v => v.Price));
        var menu = await h.SendAsync<MenuView>(new GetMenu());
        Assert.Equal(item, Assert.Single(menu.Items));
        Assert.Equal(1, await h.CountAsync("SELECT count(*) FROM audit_records WHERE action = 'operations.menu_item.created' AND resource_id = $1", item.Id));
    }

    [Fact]
    public async Task An_item_without_sizes_has_one_default_variant()
    {
        // AC-US-POS-007-02.
        await using var h = await OperationsHost.StartAsync();
        var category = await h.SendAsync<MenuCategoryView>(new CreateMenuCategory("Bánh"));
        var item = await h.SendAsync<MenuItemView>(new CreateMenuItem(category.Id, "Bánh mì que", [new("", 15_000)]));
        Assert.Equal(string.Empty, Assert.Single(item.Variants).Name);
    }

    [Fact]
    public async Task Invalid_prices_and_sizes_are_refused()
    {
        // AC-US-POS-007-04 (a fractional VND cannot be sent: prices are whole int64 values).
        await using var h = await OperationsHost.StartAsync();
        var category = await h.SendAsync<MenuCategoryView>(new CreateMenuCategory("Trà"));
        Assert.Equal(ErrorCode.InvalidInput, await h.FailureAsync<MenuItemView>(new CreateMenuItem(category.Id, "Trà đào", [new("M", -1)])));
        Assert.Equal(ErrorCode.InvalidInput, await h.FailureAsync<MenuItemView>(new CreateMenuItem(category.Id, "Trà đào", [])));
        Assert.Equal(ErrorCode.InvalidInput, await h.FailureAsync<MenuItemView>(new CreateMenuItem(category.Id, "Trà đào", [new("M", 1), new("M", 2)])));
        Assert.Equal(ErrorCode.InvalidInput, await h.FailureAsync<MenuItemView>(new CreateMenuItem(category.Id, "Trà đào", [new("", 1), new("L", 2)])));
        Assert.Equal(ErrorCode.NotFound, await h.FailureAsync<MenuItemView>(new CreateMenuItem(Guid.NewGuid(), "Trà đào", [new("M", 1)])));
    }

    [Fact]
    public async Task A_listed_item_sells_at_its_default_price_at_the_branch()
    {
        // AC-US-POS-009-01, AC-US-POS-010-01.
        await using var h = await OperationsHost.StartAsync();
        var demo = await Demo.BuildAsync(h);
        var category = await h.SendAsync<MenuCategoryView>(new CreateMenuCategory("Chưa bán"));
        await h.SendAsync<MenuItemView>(new CreateMenuItem(category.Id, "Không niêm yết", [new("", 10_000)]));

        var menu = await h.SendAsync<BranchMenuView>(new GetBranchMenu(demo.Branch.Id));
        var group = Assert.Single(menu.Categories);
        var item = Assert.Single(group.Items);
        Assert.Equal(demo.Coffee.Id, item.ItemId);
        Assert.Equal([29_000L, 35_000L], item.Variants.Select(v => v.Price));
    }

    [Fact]
    public async Task An_item_cannot_be_listed_while_a_size_has_no_recipe()
    {
        // AC-US-POS-009-07.
        await using var h = await OperationsHost.StartAsync();
        var demo = await Demo.BuildAsync(h, listed: false);
        var category = await h.SendAsync<MenuCategoryView>(new CreateMenuCategory("Trà"));
        var tea = await h.SendAsync<MenuItemView>(new CreateMenuItem(category.Id, "Trà đào", [new("M", 30_000)]));

        var error = await Assert.ThrowsAsync<VietstarException>(() => h.SendAsync<BranchMenuView>(new ListBranchMenuItem(demo.Branch.Id, tea.Id)));
        Assert.Equal(ErrorCode.FailedPrecondition, error.Code);
        Assert.Contains("recipe", error.Message, StringComparison.Ordinal);
        Assert.Empty((await h.SendAsync<BranchMenuView>(new GetBranchMenu(demo.Branch.Id))).Categories);
    }

    [Fact]
    public async Task Menu_permissions_are_checked_at_the_right_scope()
    {
        await using var h = await OperationsHost.StartAsync();
        var a = await Demo.BuildAsync(h, listed: false, code: "QA");
        var b = await Demo.BuildAsync(h, listed: false, code: "QB");
        var managerA = await h.StaffAsync("manager.a", AccessScope.Branch(a.Branch.Id), OperationsPermissions.BranchMenuManage, OperationsPermissions.MenuRead, OperationsPermissions.MenuManage);

        // Managing company master data needs Global, even for a holder at a branch (BR-POS-006); reading it does not
        // (implementation plan 06.2, section 3, point 2).
        Assert.Equal(ErrorCode.PermissionDenied, await h.FailureAsync<MenuCategoryView>(new CreateMenuCategory("X"), managerA));
        Assert.Equal(2, (await h.SendAsync<MenuView>(new GetMenu(), managerA)).Items.Count);
        // Branch listing is checked at the named branch: A yes, B no.
        await h.SendAsync<BranchMenuView>(new ListBranchMenuItem(a.Branch.Id, a.Coffee.Id), managerA);
        Assert.Equal(ErrorCode.PermissionDenied, await h.FailureAsync<BranchMenuView>(new ListBranchMenuItem(b.Branch.Id, b.Coffee.Id), managerA));
        Assert.Equal(ErrorCode.PermissionDenied, await h.FailureAsync<BranchMenuView>(new GetBranchMenu(b.Branch.Id), managerA));
        Assert.Single((await h.SendAsync<BranchMenuView>(new GetBranchMenu(a.Branch.Id), managerA)).Categories);
    }
}
