using Grpc.Core;
using Vietstar.Operations.Tests.Support;
using Vietstar.Operations.V1;

namespace Vietstar.Operations.Tests;

public sealed partial class TransportTests
{
    [Fact]
    public async Task Lists_page_over_the_wire()
    {
        // The tables of the 06.3 screens page on the server: page_size and page_token in, next_page_token out, empty on
        // the last page; a token of another list or a size out of range is INVALID_ARGUMENT.
        await using var h = await OperationsHost.StartAsync(realPolicy: true, listen: true);
        var (channel, browser) = Connect(h);
        using var _ = channel;
        var admin = Session(h.AdminToken!);
        var demo = await Demo.BuildAsync(h);
        var branch = demo.Branch.Id.ToString();
        var menu = new MenuService.MenuServiceClient(browser);
        var inventory = new InventoryService.InventoryServiceClient(browser);
        var branches = new BranchService.BranchServiceClient(browser);

        var first = await inventory.ListIngredientsAsync(new ListIngredientsRequest { PageSize = 3 }, admin, cancellationToken: Ct);
        Assert.Equal(3, first.Ingredients.Count);
        Assert.NotEmpty(first.NextPageToken);
        var second = await inventory.ListIngredientsAsync(new ListIngredientsRequest { PageSize = 3, PageToken = first.NextPageToken }, admin, cancellationToken: Ct);
        Assert.Single(second.Ingredients);
        Assert.Empty(second.NextPageToken);
        var all = await inventory.ListIngredientsAsync(new ListIngredientsRequest(), admin, cancellationToken: Ct);
        Assert.Equal(first.Ingredients.Concat(second.Ingredients).Select(i => i.Id), all.Ingredients.Select(i => i.Id));
        Assert.Empty(all.NextPageToken);

        var items = await menu.ListMenuItemsAsync(new ListMenuItemsRequest { CategoryId = demo.Coffee.CategoryId.ToString() }, admin, cancellationToken: Ct);
        Assert.Equal([demo.Coffee.Id.ToString()], items.Items.Select(i => i.Id));
        Assert.Equal(2, items.Items[0].Variants.Count);
        await menu.SetBranchVariantPriceAsync(new SetBranchVariantPriceRequest { BranchId = branch, VariantId = demo.Medium.Id.ToString(), PriceVnd = 32_000 },
            admin, cancellationToken: Ct);
        var listed = Assert.Single((await menu.ListBranchMenuItemsAsync(new ListBranchMenuItemsRequest { BranchId = branch }, admin, cancellationToken: Ct)).Items);
        Assert.Equal([(true, 32_000L), (false, 0L)], listed.Sizes.Select(s => (s.HasBranchPriceVnd, s.BranchPriceVnd)));
        Assert.Empty((await menu.ListBranchModifierGroupsAsync(new ListBranchModifierGroupsRequest { BranchId = branch }, admin, cancellationToken: Ct)).ModifierGroups);
        Assert.Empty((await menu.ListModifierGroupsAsync(new ListModifierGroupsRequest { ActiveOnly = true }, admin, cancellationToken: Ct)).ModifierGroups);

        foreach (var code in new[] { "B1", "B2" })
        {
            await branches.CreateTableAsync(new CreateTableRequest { BranchId = branch, Code = code }, admin, cancellationToken: Ct);
        }
        var tables = await branches.ListTablesAsync(new ListTablesRequest { BranchId = branch, PageSize = 1 }, admin, cancellationToken: Ct);
        Assert.Equal(["B1"], tables.Tables.Select(t => t.Code));

        Assert.Equal(StatusCode.InvalidArgument, await CodeAsync(async () => await branches.ListTablesAsync(
            new ListTablesRequest { BranchId = branch, PageToken = first.NextPageToken }, admin, cancellationToken: Ct)));
        Assert.Equal(StatusCode.InvalidArgument, await CodeAsync(async () => await menu.ListMenuItemsAsync(
            new ListMenuItemsRequest { PageSize = 201 }, admin, cancellationToken: Ct)));
        Assert.Equal(StatusCode.InvalidArgument, await CodeAsync(async () => await menu.ListMenuItemsAsync(
            new ListMenuItemsRequest { CategoryId = "not-a-uuid" }, admin, cancellationToken: Ct)));
    }
}
