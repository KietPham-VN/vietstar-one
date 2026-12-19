using Vietstar.Application;
using Vietstar.Operations.Branches;
using Vietstar.Operations.Branches.Features;
using Vietstar.Operations.Inventory;
using Vietstar.Operations.Inventory.Features;
using Vietstar.Operations.Menu;
using Vietstar.Operations.Menu.Features;
using Vietstar.Operations.Recipes;
using Vietstar.Operations.Recipes.Features;
using Vietstar.Operations.Tests.Support;
using Vietstar.SharedKernel;

namespace Vietstar.Operations.Tests;

/// <summary>
/// The keyset pages of the menu, branch menu, ingredient and table lists (AGENTS.md: tables page on the server): rows
/// in (name, id) order, each once, a token bound to its list and filters, and the sizes 1 to 200.
/// </summary>
public sealed class PagingTests
{
    /// <summary>Every page of a list, from the first, with the size given.</summary>
    private static async Task<List<T>> AllPagesAsync<T>(Func<string, Task<Page<T>>> page)
    {
        var rows = new List<T>();
        var token = string.Empty;
        do
        {
            var next = await page(token);
            Assert.NotEmpty(next.Rows);
            rows.AddRange(next.Rows);
            token = next.NextPageToken ?? string.Empty;
        }
        while (token.Length > 0);
        return rows;
    }

    private static async Task<MenuItemView> ItemAsync(OperationsHost h, Guid category, string name, IngredientView cup)
    {
        var item = await h.SendAsync<MenuItemView>(new CreateMenuItem(category, name, [new("", 20_000)]));
        await h.SendAsync<RecipeView>(new PublishRecipe(item.Variants[0].Id, [new(cup.Id, 1_000, EnteredUnit.Piece)]));
        return item;
    }

    [Fact]
    public async Task Menu_items_page_by_name_within_their_filters()
    {
        await using var h = await OperationsHost.StartAsync();
        var demo = await Demo.BuildAsync(h);
        var tea = await h.SendAsync<MenuCategoryView>(new CreateMenuCategory("Trà"));
        foreach (var name in new[] { "Trà đào", "Trà chanh", "Trà sen", "Trà vải", "Trà gừng" })
        {
            await ItemAsync(h, tea.Id, name, demo.Cup);
        }
        var stopped = await ItemAsync(h, tea.Id, "Trà atiso", demo.Cup);
        await h.SendAsync<MenuItemView>(new SetMenuItemActive(stopped.Id, false, stopped.Version));

        var paged = await AllPagesAsync(token => h.SendAsync<Page<MenuItemView>>(new ListMenuItems(tea.Id, PageSize: 2, PageToken: token)));
        var whole = (await h.SendAsync<MenuView>(new GetMenu())).Items.Where(i => i.CategoryId == tea.Id).ToList();
        Assert.Equal(6, paged.Count);
        Assert.Equal(paged.Select(i => i.Id).Distinct().Count(), paged.Count);
        Assert.Equal(whole.Select(i => i.Name).Order(StringComparer.Ordinal), paged.Select(i => i.Name).Order(StringComparer.Ordinal));
        Assert.False(Assert.Single(paged, i => i.Id == stopped.Id).Active);

        var onSale = await AllPagesAsync(token => h.SendAsync<Page<MenuItemView>>(new ListMenuItems(tea.Id, ActiveOnly: true, PageSize: 4, PageToken: token)));
        Assert.Equal(5, onSale.Count);
        Assert.DoesNotContain(onSale, i => i.Id == stopped.Id);
        var everyCategory = await AllPagesAsync(token => h.SendAsync<Page<MenuItemView>>(new ListMenuItems(PageToken: token)));
        Assert.Contains(everyCategory, i => i.Id == demo.Coffee.Id);
        Assert.Equal(demo.Coffee.Variants, everyCategory.Single(i => i.Id == demo.Coffee.Id).Variants);
    }

    [Fact]
    public async Task A_page_token_only_continues_its_own_list_and_filters()
    {
        await using var h = await OperationsHost.StartAsync();
        var demo = await Demo.BuildAsync(h);
        var tea = await h.SendAsync<MenuCategoryView>(new CreateMenuCategory("Trà"));
        await ItemAsync(h, tea.Id, "Trà đào", demo.Cup);
        await ItemAsync(h, tea.Id, "Trà sen", demo.Cup);

        var first = await h.SendAsync<Page<MenuItemView>>(new ListMenuItems(tea.Id, PageSize: 1));
        var token = Assert.IsType<string>(first.NextPageToken);
        Assert.Equal(ErrorCode.InvalidInput, await h.FailureAsync<Page<MenuItemView>>(new ListMenuItems(tea.Id, ActiveOnly: true, PageToken: token)));
        Assert.Equal(ErrorCode.InvalidInput, await h.FailureAsync<Page<MenuItemView>>(new ListMenuItems(PageToken: token)));
        Assert.Equal(ErrorCode.InvalidInput, await h.FailureAsync<Page<ModifierGroupView>>(new ListModifierGroups(PageToken: token)));
        Assert.Equal(ErrorCode.InvalidInput, await h.FailureAsync<Page<MenuItemView>>(new ListMenuItems(tea.Id, PageToken: "not-a-token")));
        Assert.Equal(ErrorCode.InvalidInput, await h.FailureAsync<Page<MenuItemView>>(new ListMenuItems(PageSize: 201)));
        Assert.Equal(ErrorCode.InvalidInput, await h.FailureAsync<Page<TableView>>(new ListTables(demo.Branch.Id, PageSize: -1)));
        Assert.Single((await h.SendAsync<Page<MenuItemView>>(new ListMenuItems(tea.Id, PageSize: 1, PageToken: token))).Rows);
    }

    [Fact]
    public async Task Modifier_groups_page_by_name_with_all_their_modifiers()
    {
        await using var h = await OperationsHost.StartAsync();
        var size = await h.SendAsync<ModifierGroupView>(new CreateModifierGroup("Đường", 0, 1, [new("Ít đường", 0), new("Không đường", 0)]));
        await h.SendAsync<ModifierGroupView>(new CreateModifierGroup("Topping", 0, 3, [new("Trân châu", 5_000)]));
        var ice = await h.SendAsync<ModifierGroupView>(new CreateModifierGroup("Đá", 0, 1, [new("Ít đá", 0)]));
        await h.SendAsync<ModifierGroupView>(new SetModifierGroupActive(ice.Id, false, ice.Version));

        var all = await AllPagesAsync(token => h.SendAsync<Page<ModifierGroupView>>(new ListModifierGroups(PageSize: 1, PageToken: token)));
        Assert.Equal(3, all.Count);
        Assert.Equal(["Ít đường", "Không đường"], all.Single(g => g.Id == size.Id).Modifiers.Select(m => m.Name));
        var active = await AllPagesAsync(token => h.SendAsync<Page<ModifierGroupView>>(new ListModifierGroups(ActiveOnly: true, PageToken: token)));
        Assert.Equal(2, active.Count);
        Assert.DoesNotContain(active, g => g.Id == ice.Id);
    }

    [Fact]
    public async Task A_branch_lists_its_items_with_its_values_a_page_at_a_time()
    {
        // PBD-01: the company item with the branch's own price and sold-out mark.
        await using var h = await OperationsHost.StartAsync();
        var demo = await Demo.BuildAsync(h, code: "QA");
        var tea = await h.SendAsync<MenuCategoryView>(new CreateMenuCategory("Trà"));
        foreach (var name in new[] { "Trà đào", "Trà sen", "Trà vải" })
        {
            var item = await ItemAsync(h, tea.Id, name, demo.Cup);
            await h.SendAsync<BranchMenuView>(new ListBranchMenuItem(demo.Branch.Id, item.Id));
        }
        await ItemAsync(h, tea.Id, "Trà gừng", demo.Cup);
        await h.SendAsync<BranchMenuSettingsView>(new SetBranchVariantPrice(demo.Branch.Id, demo.Medium.Id, 32_000));
        await h.SendAsync<BranchMenuSettingsView>(new SetBranchItemSoldOut(demo.Branch.Id, demo.Coffee.Id, true));

        var listed = await AllPagesAsync(token =>
            h.SendAsync<Page<BranchMenuListingView>>(new ListBranchMenuItems(demo.Branch.Id, PageSize: 2, PageToken: token)));
        Assert.Equal(4, listed.Count);
        Assert.DoesNotContain(listed, i => i.Name == "Trà gừng");
        var coffee = listed.Single(i => i.ItemId == demo.Coffee.Id);
        Assert.Equal((demo.Coffee.Name, $"Cà phê QA", true, true), (coffee.Name, coffee.CategoryName, coffee.Active, coffee.SoldOut));
        Assert.Equal([("M", 29_000L, (long?)32_000), ("L", 35_000L, null)], coffee.Sizes.Select(s => (s.Name, s.DefaultPrice, s.BranchPrice)));

        // A token of one branch does not page another.
        var b = await h.SendAsync<BranchView>(new CreateBranch("QB", "Vietstar QB", "1 Nguyễn Huệ"));
        var token = Assert.IsType<string>((await h.SendAsync<Page<BranchMenuListingView>>(new ListBranchMenuItems(demo.Branch.Id, PageSize: 1))).NextPageToken);
        Assert.Equal(ErrorCode.InvalidInput, await h.FailureAsync<Page<BranchMenuListingView>>(new ListBranchMenuItems(b.Id, PageToken: token)));
        Assert.Empty((await h.SendAsync<Page<BranchMenuListingView>>(new ListBranchMenuItems(b.Id))).Rows);
        Assert.Equal(ErrorCode.NotFound, await h.FailureAsync<Page<BranchMenuListingView>>(new ListBranchMenuItems(Guid.NewGuid())));
    }

    [Fact]
    public async Task A_branch_lists_the_groups_offered_with_its_items_and_their_sold_out_marks()
    {
        await using var h = await OperationsHost.StartAsync();
        var demo = await Demo.BuildAsync(h);
        var sugar = await h.SendAsync<ModifierGroupView>(new CreateModifierGroup("Đường", 0, 1, [new("Ít đường", 0), new("Không đường", 0)]));
        var topping = await h.SendAsync<ModifierGroupView>(new CreateModifierGroup("Topping", 0, 3, [new("Trân châu", 5_000)]));
        await h.SendAsync<ModifierGroupView>(new CreateModifierGroup("Không dùng", 0, 1, [new("Thạch", 5_000)]));
        await h.SendAsync<ModifierGroupView>(new UpdateModifierGroup(sugar.Id, "Đường", 0, 1,
            [new(sugar.Modifiers[0].Id, "Ít đường", 0, true), new(sugar.Modifiers[1].Id, "Không đường", 0, false)], sugar.Version));
        await h.SendAsync<MenuItemView>(new SetItemModifierGroups(demo.Coffee.Id, [sugar.Id, topping.Id], demo.Coffee.Version));
        await h.SendAsync<BranchMenuSettingsView>(new SetBranchModifierSoldOut(demo.Branch.Id, topping.Modifiers[0].Id, true));

        var groups = await AllPagesAsync(token =>
            h.SendAsync<Page<BranchMenuModifierGroup>>(new ListBranchModifierGroups(demo.Branch.Id, PageSize: 1, PageToken: token)));
        Assert.Equal([sugar.Id, topping.Id], groups.Select(g => g.GroupId).Order());
        Assert.Equal(["Ít đường"], groups.Single(g => g.GroupId == sugar.Id).Modifiers.Select(m => m.Name));
        Assert.True(Assert.Single(groups.Single(g => g.GroupId == topping.Id).Modifiers).SoldOut);
    }

    [Fact]
    public async Task Ingredients_page_by_name_and_a_size_of_zero_lists_them_all_for_the_pickers()
    {
        await using var h = await OperationsHost.StartAsync();
        var demo = await Demo.BuildAsync(h);
        var all = await h.SendAsync<Page<IngredientView>>(new ListIngredients());
        Assert.Null(all.NextPageToken);
        Assert.Equal([demo.Beans.Id, demo.Milk.Id, demo.Ice.Id, demo.Cup.Id], all.Rows.Select(i => i.Id).Order());

        var paged = await AllPagesAsync(token => h.SendAsync<Page<IngredientView>>(new ListIngredients(3, token)));
        Assert.Equal(all.Rows.Select(i => i.Id), paged.Select(i => i.Id));
        var token = Assert.IsType<string>((await h.SendAsync<Page<IngredientView>>(new ListIngredients(3))).NextPageToken);
        Assert.Equal(ErrorCode.InvalidInput, await h.FailureAsync<Page<IngredientView>>(new ListIngredients(0, token)));
    }

    [Fact]
    public async Task Tables_page_by_code()
    {
        await using var h = await OperationsHost.StartAsync();
        var a = await h.SendAsync<BranchView>(new CreateBranch("QA", "Vietstar QA", "1 Lê Lợi"));
        foreach (var code in new[] { "B3", "B1", "B5", "B2", "B4" })
        {
            await h.SendAsync<TableView>(new CreateTable(a.Id, code));
        }
        var first = await h.SendAsync<Page<TableView>>(new ListTables(a.Id, PageSize: 2));
        Assert.Equal(["B1", "B2"], first.Rows.Select(t => t.Code));
        var tables = await AllPagesAsync(token => h.SendAsync<Page<TableView>>(new ListTables(a.Id, PageSize: 2, PageToken: token)));
        Assert.Equal(["B1", "B2", "B3", "B4", "B5"], tables.Select(t => t.Code));
        Assert.Null((await h.SendAsync<Page<TableView>>(new ListTables(a.Id))).NextPageToken);
    }
}
