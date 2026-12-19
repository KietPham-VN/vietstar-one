using Grpc.Core;
using Vietstar.Operations.Tests.Support;
using Vietstar.Operations.V1;

namespace Vietstar.Operations.Tests;

public sealed partial class TransportTests
{
    [Fact]
    public async Task Menu_editing_over_the_wire()
    {
        // Increment 06.3: every menu and table edit the browser sends, and the refusals the screens show (two sizes or
        // modifiers of one name in a request are invalid input; a name another item or category holds is a conflict).
        await using var h = await OperationsHost.StartAsync(realPolicy: true, listen: true);
        var (channel, browser) = Connect(h);
        using var _ = channel;
        var admin = Session(h.AdminToken!);
        var demo = await Demo.BuildAsync(h);
        var branch = demo.Branch.Id.ToString();
        var menu = new MenuService.MenuServiceClient(browser);

        var categories = (await menu.GetMenuAsync(new GetMenuRequest(), admin, cancellationToken: Ct)).Categories;
        var category = categories.Single();
        var tea = (await menu.CreateMenuCategoryAsync(new CreateMenuCategoryRequest { Name = "Trà" }, admin, cancellationToken: Ct)).Category;
        Assert.Equal(StatusCode.AlreadyExists, await CodeAsync(async () => await menu.UpdateMenuCategoryAsync(new UpdateMenuCategoryRequest
        {
            CategoryId = tea.Id,
            Name = category.Name,
            Position = tea.Position,
            ExpectedVersion = tea.Version,
        }, admin, cancellationToken: Ct)));
        tea = (await menu.UpdateMenuCategoryAsync(new UpdateMenuCategoryRequest { CategoryId = tea.Id, Name = "Trà trái cây", Position = 1, ExpectedVersion = tea.Version },
            admin, cancellationToken: Ct)).Category;
        Assert.Equal(("Trà trái cây", 1), (tea.Name, tea.Position));
        tea = (await menu.SetMenuCategoryActiveAsync(new SetMenuCategoryActiveRequest { CategoryId = tea.Id, ExpectedVersion = tea.Version },
            admin, cancellationToken: Ct)).Category;
        Assert.False(tea.Active);
        Assert.Equal(StatusCode.FailedPrecondition, await CodeAsync(async () => await menu.SetMenuCategoryActiveAsync(
            new SetMenuCategoryActiveRequest { CategoryId = tea.Id, ExpectedVersion = tea.Version }, admin, cancellationToken: Ct)));

        var coffee = demo.Coffee;
        var sizes = coffee.Variants.Select(v => new VariantChange { Id = v.Id.ToString(), Name = v.Name, PriceVnd = v.Price, Active = true }).ToList();
        Assert.Equal(StatusCode.NotFound, await CodeAsync(async () => await menu.UpdateMenuItemAsync(new UpdateMenuItemRequest
        {
            ItemId = Guid.NewGuid().ToString(),
            CategoryId = category.Id,
            Name = "Không có",
            Variants = { sizes },
            ExpectedVersion = 1,
        }, admin, cancellationToken: Ct)));
        Assert.Equal(StatusCode.InvalidArgument, await CodeAsync(async () => await menu.UpdateMenuItemAsync(new UpdateMenuItemRequest
        {
            ItemId = coffee.Id.ToString(),
            CategoryId = category.Id,
            Name = coffee.Name,
            Variants = { sizes, new VariantChange { Name = "M", PriceVnd = 30_000, Active = true } },
            ExpectedVersion = coffee.Version,
        }, admin, cancellationToken: Ct)));
        var item = (await menu.UpdateMenuItemAsync(new UpdateMenuItemRequest
        {
            ItemId = coffee.Id.ToString(),
            CategoryId = category.Id,
            Name = "Cà phê sữa",
            Variants = { sizes, new VariantChange { Name = "S", PriceVnd = 25_000, Active = true } },
            ExpectedVersion = coffee.Version,
        }, admin, cancellationToken: Ct)).Item;
        Assert.Equal(("Cà phê sữa", 3), (item.Name, item.Variants.Count));
        var other = (await menu.CreateMenuItemAsync(new CreateMenuItemRequest
        {
            CategoryId = category.Id,
            Name = "Bạc xỉu",
            Variants = { new VariantInput { Name = "M", PriceVnd = 30_000 } },
        }, admin, cancellationToken: Ct)).Item;
        Assert.Equal(StatusCode.AlreadyExists, await CodeAsync(async () => await menu.UpdateMenuItemAsync(new UpdateMenuItemRequest
        {
            ItemId = other.Id,
            CategoryId = category.Id,
            Name = item.Name,
            Variants = { other.Variants.Select(v => new VariantChange { Id = v.Id, Name = v.Name, PriceVnd = v.PriceVnd, Active = true }) },
            ExpectedVersion = other.Version,
        }, admin, cancellationToken: Ct)));
        other = (await menu.SetMenuItemActiveAsync(new SetMenuItemActiveRequest { ItemId = other.Id, ExpectedVersion = other.Version }, admin, cancellationToken: Ct)).Item;
        Assert.Equal(StatusCode.FailedPrecondition, await CodeAsync(async () => await menu.SetMenuItemActiveAsync(
            new SetMenuItemActiveRequest { ItemId = other.Id, ExpectedVersion = other.Version }, admin, cancellationToken: Ct)));

        var sugar = (await menu.CreateModifierGroupAsync(new CreateModifierGroupRequest
        {
            Name = "Đường",
            MaxSelected = 1,
            Modifiers = { new ModifierInput { Name = "Ít đường" }, new ModifierInput { Name = "Không đường" } },
        }, admin, cancellationToken: Ct)).Group;
        var topping = (await menu.CreateModifierGroupAsync(new CreateModifierGroupRequest
        {
            Name = "Topping",
            MaxSelected = 2,
            Modifiers = { new ModifierInput { Name = "Thạch", PriceVnd = 5_000 } },
        }, admin, cancellationToken: Ct)).Group;
        static ModifierChange Kept(Modifier m) => new() { Id = m.Id, Name = m.Name, PriceVnd = m.PriceVnd, Active = m.Active };
        Assert.Equal(StatusCode.InvalidArgument, await CodeAsync(async () => await menu.UpdateModifierGroupAsync(new UpdateModifierGroupRequest
        {
            GroupId = sugar.Id,
            Name = sugar.Name,
            MaxSelected = 1,
            Modifiers = { Kept(sugar.Modifiers[0]) },
            ExpectedVersion = sugar.Version,
        }, admin, cancellationToken: Ct)));
        Assert.Equal(StatusCode.InvalidArgument, await CodeAsync(async () => await menu.UpdateModifierGroupAsync(new UpdateModifierGroupRequest
        {
            GroupId = sugar.Id,
            Name = sugar.Name,
            MaxSelected = 1,
            Modifiers = { sugar.Modifiers.Select(Kept), new ModifierChange { Name = "Ít đường", Active = true } },
            ExpectedVersion = sugar.Version,
        }, admin, cancellationToken: Ct)));
        sugar = (await menu.UpdateModifierGroupAsync(new UpdateModifierGroupRequest
        {
            GroupId = sugar.Id,
            Name = "Mức đường",
            MinSelected = 1,
            MaxSelected = 1,
            Modifiers = { sugar.Modifiers.Select(Kept), new ModifierChange { Name = "Nhiều đường", PriceVnd = 0, Active = true } },
            ExpectedVersion = sugar.Version,
        }, admin, cancellationToken: Ct)).Group;
        Assert.Equal(("Mức đường", 1, 3), (sugar.Name, sugar.MinSelected, sugar.Modifiers.Count));

        item = (await menu.SetItemModifierGroupsAsync(new SetItemModifierGroupsRequest { ItemId = item.Id, GroupIds = { sugar.Id, topping.Id }, ExpectedVersion = item.Version },
            admin, cancellationToken: Ct)).Item;
        item = (await menu.SetItemModifierGroupsAsync(new SetItemModifierGroupsRequest { ItemId = item.Id, GroupIds = { topping.Id, sugar.Id }, ExpectedVersion = item.Version },
            admin, cancellationToken: Ct)).Item;
        Assert.Equal([topping.Id, sugar.Id], item.ModifierGroupIds);
        topping = (await menu.SetModifierGroupActiveAsync(new SetModifierGroupActiveRequest { GroupId = topping.Id, ExpectedVersion = topping.Version },
            admin, cancellationToken: Ct)).Group;
        Assert.Equal(StatusCode.FailedPrecondition, await CodeAsync(async () => await menu.SetModifierGroupActiveAsync(
            new SetModifierGroupActiveRequest { GroupId = topping.Id, ExpectedVersion = topping.Version }, admin, cancellationToken: Ct)));

        await menu.SetBranchModifierSoldOutAsync(new SetBranchModifierSoldOutRequest { BranchId = branch, ModifierId = sugar.Modifiers[0].Id, SoldOut = true },
            admin, cancellationToken: Ct);
        var settings = (await menu.GetBranchMenuSettingsAsync(new GetBranchMenuSettingsRequest { BranchId = branch }, admin, cancellationToken: Ct)).Settings;
        Assert.Equal([sugar.Modifiers[0].Id], settings.SoldOutModifierIds);
        await menu.UnlistBranchMenuItemAsync(new UnlistBranchMenuItemRequest { BranchId = branch, ItemId = item.Id }, admin, cancellationToken: Ct);
        Assert.Empty((await menu.GetBranchMenuAsync(new GetBranchMenuRequest { BranchId = branch }, admin, cancellationToken: Ct)).Menu.Categories);

        var branches = new BranchService.BranchServiceClient(browser);
        var table = (await branches.CreateTableAsync(new CreateTableRequest { BranchId = branch, Code = "B1" }, admin, cancellationToken: Ct)).Table;
        table = (await branches.UpdateTableAsync(new UpdateTableRequest { TableId = table.Id, Code = "B01", ExpectedVersion = table.Version }, admin, cancellationToken: Ct)).Table;
        Assert.Equal("B01", table.Code);
        Assert.Equal(StatusCode.FailedPrecondition, await CodeAsync(async () => await branches.SetTableActiveAsync(
            new SetTableActiveRequest { TableId = table.Id, Active = true, ExpectedVersion = table.Version }, admin, cancellationToken: Ct)));
    }
}
