using Grpc.Core;
using Mediator;
using Vietstar.Operations.Menu;
using Vietstar.Operations.Menu.Features;
using static Vietstar.Transport.Grpc.Operations.OperationsMapping;
using V1 = Vietstar.Operations.V1;

namespace Vietstar.Transport.Grpc.Operations;

/// <summary>The company menu and the branch menus (US-POS-007 to 010).</summary>
public sealed class MenuGrpcService(CallerAuthenticator auth, ISender sender) : V1.MenuService.MenuServiceBase
{
    public override async Task<V1.CreateMenuCategoryResponse> CreateMenuCategory(V1.CreateMenuCategoryRequest request, ServerCallContext context)
    {
        await auth.CallerAsync(context, Csrf.Required);
        var category = await sender.Send(new CreateMenuCategory(request.Name, Conversions.NonEmpty(request.IdempotencyKey)), context.CancellationToken);
        return new() { Category = Category(category) };
    }

    public override async Task<V1.UpdateMenuCategoryResponse> UpdateMenuCategory(V1.UpdateMenuCategoryRequest request, ServerCallContext context)
    {
        await auth.CallerAsync(context, Csrf.Required);
        var category = await sender.Send(new UpdateMenuCategory(Id(request.CategoryId), request.Name, request.Position, request.ExpectedVersion,
            Conversions.NonEmpty(request.IdempotencyKey)), context.CancellationToken);
        return new() { Category = Category(category) };
    }

    public override async Task<V1.SetMenuCategoryActiveResponse> SetMenuCategoryActive(V1.SetMenuCategoryActiveRequest request, ServerCallContext context)
    {
        await auth.CallerAsync(context, Csrf.Required);
        var category = await sender.Send(new SetMenuCategoryActive(Id(request.CategoryId), request.Active, request.ExpectedVersion,
            Conversions.NonEmpty(request.IdempotencyKey)), context.CancellationToken);
        return new() { Category = Category(category) };
    }

    public override async Task<V1.CreateMenuItemResponse> CreateMenuItem(V1.CreateMenuItemRequest request, ServerCallContext context)
    {
        await auth.CallerAsync(context, Csrf.Required);
        var item = await sender.Send(new CreateMenuItem(Id(request.CategoryId), request.Name,
            [.. request.Variants.Select(v => new VariantInput(v.Name, v.PriceVnd))], Conversions.NonEmpty(request.IdempotencyKey)), context.CancellationToken);
        return new() { Item = Item(item) };
    }

    public override async Task<V1.UpdateMenuItemResponse> UpdateMenuItem(V1.UpdateMenuItemRequest request, ServerCallContext context)
    {
        await auth.CallerAsync(context, Csrf.Required);
        var item = await sender.Send(new UpdateMenuItem(Id(request.ItemId), Id(request.CategoryId), request.Name,
            [.. request.Variants.Select(v => new VariantChange(Conversions.OptionalUuid(v.Id), v.Name, v.PriceVnd, v.Active))],
            request.ExpectedVersion, Conversions.NonEmpty(request.IdempotencyKey)), context.CancellationToken);
        return new() { Item = Item(item) };
    }

    public override async Task<V1.SetMenuItemActiveResponse> SetMenuItemActive(V1.SetMenuItemActiveRequest request, ServerCallContext context)
    {
        await auth.CallerAsync(context, Csrf.Required);
        var item = await sender.Send(new SetMenuItemActive(Id(request.ItemId), request.Active, request.ExpectedVersion, Conversions.NonEmpty(request.IdempotencyKey)),
            context.CancellationToken);
        return new() { Item = Item(item) };
    }

    public override async Task<V1.CreateModifierGroupResponse> CreateModifierGroup(V1.CreateModifierGroupRequest request, ServerCallContext context)
    {
        await auth.CallerAsync(context, Csrf.Required);
        var group = await sender.Send(new CreateModifierGroup(request.Name, request.MinSelected, request.MaxSelected,
            [.. request.Modifiers.Select(m => new ModifierInput(m.Name, m.PriceVnd))], Conversions.NonEmpty(request.IdempotencyKey)), context.CancellationToken);
        return new() { Group = Group(group) };
    }

    public override async Task<V1.UpdateModifierGroupResponse> UpdateModifierGroup(V1.UpdateModifierGroupRequest request, ServerCallContext context)
    {
        await auth.CallerAsync(context, Csrf.Required);
        var group = await sender.Send(new UpdateModifierGroup(Id(request.GroupId), request.Name, request.MinSelected, request.MaxSelected,
            [.. request.Modifiers.Select(m => new ModifierChange(Conversions.OptionalUuid(m.Id), m.Name, m.PriceVnd, m.Active))],
            request.ExpectedVersion, Conversions.NonEmpty(request.IdempotencyKey)), context.CancellationToken);
        return new() { Group = Group(group) };
    }

    public override async Task<V1.SetModifierGroupActiveResponse> SetModifierGroupActive(V1.SetModifierGroupActiveRequest request, ServerCallContext context)
    {
        await auth.CallerAsync(context, Csrf.Required);
        var group = await sender.Send(new SetModifierGroupActive(Id(request.GroupId), request.Active, request.ExpectedVersion,
            Conversions.NonEmpty(request.IdempotencyKey)), context.CancellationToken);
        return new() { Group = Group(group) };
    }

    public override async Task<V1.SetItemModifierGroupsResponse> SetItemModifierGroups(V1.SetItemModifierGroupsRequest request, ServerCallContext context)
    {
        await auth.CallerAsync(context, Csrf.Required);
        var item = await sender.Send(new SetItemModifierGroups(Id(request.ItemId), [.. request.GroupIds.Select(Id)], request.ExpectedVersion,
            Conversions.NonEmpty(request.IdempotencyKey)), context.CancellationToken);
        return new() { Item = Item(item) };
    }

    public override async Task<V1.GetMenuResponse> GetMenu(V1.GetMenuRequest request, ServerCallContext context)
    {
        await auth.CallerAsync(context, Csrf.Required);
        var menu = await sender.Send(new GetMenu(), context.CancellationToken);
        OperationsGrpcExtensions.NoStore(context);
        var response = new V1.GetMenuResponse();
        response.Categories.AddRange(menu.Categories.Select(Category));
        response.Items.AddRange(menu.Items.Select(Item));
        response.ModifierGroups.AddRange(menu.ModifierGroups.Select(Group));
        return response;
    }

    public override async Task<V1.ListMenuItemsResponse> ListMenuItems(V1.ListMenuItemsRequest request, ServerCallContext context)
    {
        await auth.CallerAsync(context, Csrf.Required);
        var page = await sender.Send(new ListMenuItems(Conversions.OptionalUuid(request.CategoryId), request.ActiveOnly,
            Conversions.PageSize(request.PageSize), request.PageToken), context.CancellationToken);
        OperationsGrpcExtensions.NoStore(context);
        var response = new V1.ListMenuItemsResponse { NextPageToken = page.NextPageToken ?? string.Empty };
        response.Items.AddRange(page.Rows.Select(Item));
        return response;
    }

    public override async Task<V1.ListModifierGroupsResponse> ListModifierGroups(V1.ListModifierGroupsRequest request, ServerCallContext context)
    {
        await auth.CallerAsync(context, Csrf.Required);
        var page = await sender.Send(new ListModifierGroups(request.ActiveOnly, Conversions.PageSize(request.PageSize), request.PageToken),
            context.CancellationToken);
        OperationsGrpcExtensions.NoStore(context);
        var response = new V1.ListModifierGroupsResponse { NextPageToken = page.NextPageToken ?? string.Empty };
        response.ModifierGroups.AddRange(page.Rows.Select(Group));
        return response;
    }

    public override async Task<V1.ListBranchMenuItemsResponse> ListBranchMenuItems(V1.ListBranchMenuItemsRequest request, ServerCallContext context)
    {
        await auth.CallerAsync(context, Csrf.Required);
        var page = await sender.Send(new ListBranchMenuItems(Id(request.BranchId), Conversions.PageSize(request.PageSize), request.PageToken),
            context.CancellationToken);
        OperationsGrpcExtensions.NoStore(context);
        var response = new V1.ListBranchMenuItemsResponse { NextPageToken = page.NextPageToken ?? string.Empty };
        response.Items.AddRange(page.Rows.Select(Listing));
        return response;
    }

    public override async Task<V1.ListBranchModifierGroupsResponse> ListBranchModifierGroups(V1.ListBranchModifierGroupsRequest request, ServerCallContext context)
    {
        await auth.CallerAsync(context, Csrf.Required);
        var page = await sender.Send(new ListBranchModifierGroups(Id(request.BranchId), Conversions.PageSize(request.PageSize), request.PageToken),
            context.CancellationToken);
        OperationsGrpcExtensions.NoStore(context);
        var response = new V1.ListBranchModifierGroupsResponse { NextPageToken = page.NextPageToken ?? string.Empty };
        response.ModifierGroups.AddRange(page.Rows.Select(ModifierGroup));
        return response;
    }

    public override async Task<V1.ListBranchMenuItemResponse> ListBranchMenuItem(V1.ListBranchMenuItemRequest request, ServerCallContext context)
    {
        await auth.CallerAsync(context, Csrf.Required);
        var menu = await sender.Send(new ListBranchMenuItem(Id(request.BranchId), Id(request.ItemId), Conversions.NonEmpty(request.IdempotencyKey)),
            context.CancellationToken);
        return new() { Menu = BranchMenu(menu) };
    }

    public override async Task<V1.GetBranchMenuResponse> GetBranchMenu(V1.GetBranchMenuRequest request, ServerCallContext context)
    {
        await auth.CallerAsync(context, Csrf.Required);
        var menu = await sender.Send(new GetBranchMenu(Id(request.BranchId)), context.CancellationToken);
        OperationsGrpcExtensions.NoStore(context);
        return new() { Menu = BranchMenu(menu) };
    }

    public override async Task<V1.SetBranchVariantPriceResponse> SetBranchVariantPrice(V1.SetBranchVariantPriceRequest request, ServerCallContext context) =>
        new()
        {
            Settings = await SettingsAsync(context, new SetBranchVariantPrice(Id(request.BranchId), Id(request.VariantId),
                request.HasPriceVnd ? request.PriceVnd : null, Conversions.NonEmpty(request.IdempotencyKey))),
        };

    public override async Task<V1.SetBranchItemSoldOutResponse> SetBranchItemSoldOut(V1.SetBranchItemSoldOutRequest request, ServerCallContext context) =>
        new()
        {
            Settings = await SettingsAsync(context, new SetBranchItemSoldOut(Id(request.BranchId), Id(request.ItemId), request.SoldOut,
                Conversions.NonEmpty(request.IdempotencyKey))),
        };

    public override async Task<V1.SetBranchModifierSoldOutResponse> SetBranchModifierSoldOut(V1.SetBranchModifierSoldOutRequest request, ServerCallContext context) =>
        new()
        {
            Settings = await SettingsAsync(context, new SetBranchModifierSoldOut(Id(request.BranchId), Id(request.ModifierId), request.SoldOut,
                Conversions.NonEmpty(request.IdempotencyKey))),
        };

    public override async Task<V1.UnlistBranchMenuItemResponse> UnlistBranchMenuItem(V1.UnlistBranchMenuItemRequest request, ServerCallContext context) =>
        new()
        {
            Settings = await SettingsAsync(context, new UnlistBranchMenuItem(Id(request.BranchId), Id(request.ItemId), Conversions.NonEmpty(request.IdempotencyKey))),
        };

    public override async Task<V1.GetBranchMenuSettingsResponse> GetBranchMenuSettings(V1.GetBranchMenuSettingsRequest request, ServerCallContext context)
    {
        await auth.CallerAsync(context, Csrf.Required);
        var settings = await sender.Send(new GetBranchMenuSettings(Id(request.BranchId)), context.CancellationToken);
        OperationsGrpcExtensions.NoStore(context);
        return new() { Settings = Settings(settings) };
    }

    private async Task<V1.BranchMenuSettings> SettingsAsync(ServerCallContext context, Application.IAppCommand<BranchMenuSettingsView> command)
    {
        await auth.CallerAsync(context, Csrf.Required);
        return Settings(await sender.Send(command, context.CancellationToken));
    }
}
