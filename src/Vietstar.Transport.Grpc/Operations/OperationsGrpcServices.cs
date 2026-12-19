using Grpc.Core;
using Mediator;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Routing;
using Vietstar.Operations.Audit.Features;
using Vietstar.Operations.Branches.Features;
using Vietstar.Operations.Inventory.Features;
using Vietstar.Operations.Menu;
using Vietstar.Operations.Menu.Features;
using Vietstar.Operations.Payments.Features;
using Vietstar.Operations.Recipes;
using Vietstar.Operations.Recipes.Features;
using Vietstar.Operations.Reporting.Features;
using Vietstar.Operations.Sales;
using Vietstar.Operations.Sales.Features;
using Vietstar.Operations.Shifts.Features;
using static Vietstar.Transport.Grpc.Operations.OperationsMapping;
using V1 = Vietstar.Operations.V1;

namespace Vietstar.Transport.Grpc.Operations;

// Every call needs a staff session; the module authorizes each request at the scope it names or at the branch its
// resource belongs to (ADR 0014). Reads are not cached.

public sealed class BranchGrpcService(CallerAuthenticator auth, ISender sender) : V1.BranchService.BranchServiceBase
{
    public override async Task<V1.CreateBranchResponse> CreateBranch(V1.CreateBranchRequest request, ServerCallContext context)
    {
        await auth.CallerAsync(context, Csrf.Required);
        var branch = await sender.Send(new CreateBranch(request.Code, request.Name, request.Address, Conversions.NonEmpty(request.IdempotencyKey)),
            context.CancellationToken);
        return new() { Branch = Branch(branch) };
    }

    public override async Task<V1.ListBranchesResponse> ListBranches(V1.ListBranchesRequest request, ServerCallContext context)
    {
        await auth.CallerAsync(context, Csrf.Required);
        var branches = await sender.Send(new ListBranches(), context.CancellationToken);
        OperationsGrpcExtensions.NoStore(context);
        var response = new V1.ListBranchesResponse();
        response.Branches.AddRange(branches.Select(Branch));
        return response;
    }

    public override async Task<V1.UpdateBranchResponse> UpdateBranch(V1.UpdateBranchRequest request, ServerCallContext context)
    {
        await auth.CallerAsync(context, Csrf.Required);
        var branch = await sender.Send(new UpdateBranch(Id(request.BranchId), request.Name, request.Address, request.ExpectedVersion,
            Conversions.NonEmpty(request.IdempotencyKey)), context.CancellationToken);
        return new() { Branch = Branch(branch) };
    }

    public override async Task<V1.DeactivateBranchResponse> DeactivateBranch(V1.DeactivateBranchRequest request, ServerCallContext context)
    {
        await auth.CallerAsync(context, Csrf.Required);
        var branch = await sender.Send(new DeactivateBranch(Id(request.BranchId), request.ExpectedVersion, Conversions.NonEmpty(request.IdempotencyKey)),
            context.CancellationToken);
        return new() { Branch = Branch(branch) };
    }

    public override async Task<V1.ReactivateBranchResponse> ReactivateBranch(V1.ReactivateBranchRequest request, ServerCallContext context)
    {
        await auth.CallerAsync(context, Csrf.Required);
        var branch = await sender.Send(new ReactivateBranch(Id(request.BranchId), request.ExpectedVersion, Conversions.NonEmpty(request.IdempotencyKey)),
            context.CancellationToken);
        return new() { Branch = Branch(branch) };
    }

    public override async Task<V1.GetBranchActivityResponse> GetBranchActivity(V1.GetBranchActivityRequest request, ServerCallContext context)
    {
        await auth.CallerAsync(context, Csrf.Required);
        var activity = await sender.Send(new GetBranchActivity(Id(request.BranchId)), context.CancellationToken);
        OperationsGrpcExtensions.NoStore(context);
        return new() { OpenShift = activity.OpenShift, UnfinishedOrders = activity.UnfinishedOrders };
    }
}

public sealed class OperationalAuditGrpcService(CallerAuthenticator auth, ISender sender) : V1.OperationalAuditService.OperationalAuditServiceBase
{
    public override async Task<V1.ListOperationalAuditResponse> ListOperationalAudit(V1.ListOperationalAuditRequest request, ServerCallContext context)
    {
        await auth.CallerAsync(context, Csrf.Required);
        var page = await sender.Send(new ListOperationalAudit(
            Conversions.OptionalUuid(request.BranchId), Conversions.NonEmpty(request.Action),
            string.IsNullOrEmpty(request.FromDate) ? null : Date(request.FromDate), string.IsNullOrEmpty(request.ToDate) ? null : Date(request.ToDate),
            Conversions.PageSize(request.PageSize), request.PageToken), context.CancellationToken);
        OperationsGrpcExtensions.NoStore(context);
        var response = new V1.ListOperationalAuditResponse { NextPageToken = page.NextPageToken ?? string.Empty };
        response.Records.AddRange(page.Rows.Select(AuditRecord));
        return response;
    }
}

public sealed class MenuGrpcService(CallerAuthenticator auth, ISender sender) : V1.MenuService.MenuServiceBase
{
    public override async Task<V1.CreateMenuCategoryResponse> CreateMenuCategory(V1.CreateMenuCategoryRequest request, ServerCallContext context)
    {
        await auth.CallerAsync(context, Csrf.Required);
        var category = await sender.Send(new CreateMenuCategory(request.Name, Conversions.NonEmpty(request.IdempotencyKey)), context.CancellationToken);
        return new() { Category = Category(category) };
    }

    public override async Task<V1.CreateMenuItemResponse> CreateMenuItem(V1.CreateMenuItemRequest request, ServerCallContext context)
    {
        await auth.CallerAsync(context, Csrf.Required);
        var item = await sender.Send(new CreateMenuItem(Id(request.CategoryId), request.Name,
            [.. request.Variants.Select(v => new VariantInput(v.Name, v.PriceVnd))], Conversions.NonEmpty(request.IdempotencyKey)), context.CancellationToken);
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
}

public sealed class InventoryGrpcService(CallerAuthenticator auth, ISender sender) : V1.InventoryService.InventoryServiceBase
{
    public override async Task<V1.CreateIngredientResponse> CreateIngredient(V1.CreateIngredientRequest request, ServerCallContext context)
    {
        await auth.CallerAsync(context, Csrf.Required);
        var ingredient = await sender.Send(new CreateIngredient(request.Name, Unit(request.BaseUnit), Conversions.NonEmpty(request.IdempotencyKey)),
            context.CancellationToken);
        return new() { Ingredient = Ingredient(ingredient) };
    }

    public override async Task<V1.ListIngredientsResponse> ListIngredients(V1.ListIngredientsRequest request, ServerCallContext context)
    {
        await auth.CallerAsync(context, Csrf.Required);
        var ingredients = await sender.Send(new ListIngredients(), context.CancellationToken);
        OperationsGrpcExtensions.NoStore(context);
        var response = new V1.ListIngredientsResponse();
        response.Ingredients.AddRange(ingredients.Select(Ingredient));
        return response;
    }

    public override async Task<V1.ReceiveStockResponse> ReceiveStock(V1.ReceiveStockRequest request, ServerCallContext context)
    {
        await auth.CallerAsync(context, Csrf.Required);
        var movement = await sender.Send(new ReceiveStock(
            Id(request.BranchId), Id(request.IngredientId), Milli(request.Quantity), Entered(request.Unit),
            request.UnitCost?.MicroVnd ?? throw GrpcErrors.Invalid(), Conversions.FromTimestamp(request.ReceivedAt) ?? throw GrpcErrors.Invalid(),
            Conversions.NonEmpty(request.Reference), Conversions.NonEmpty(request.Note), Conversions.NonEmpty(request.IdempotencyKey)),
            context.CancellationToken);
        return new() { Movement = Movement(movement) };
    }

    public override async Task<V1.ListStockBalancesResponse> ListStockBalances(V1.ListStockBalancesRequest request, ServerCallContext context)
    {
        await auth.CallerAsync(context, Csrf.Required);
        var balances = await sender.Send(new ListStockBalances(Id(request.BranchId)), context.CancellationToken);
        OperationsGrpcExtensions.NoStore(context);
        var response = new V1.ListStockBalancesResponse();
        response.Balances.AddRange(balances.Select(Balance));
        return response;
    }

    public override async Task<V1.ListStockMovementsResponse> ListStockMovements(V1.ListStockMovementsRequest request, ServerCallContext context)
    {
        await auth.CallerAsync(context, Csrf.Required);
        var size = Conversions.PageSize(request.PageSize);
        var page = await sender.Send(new ListStockMovements(
            Id(request.BranchId), Id(request.IngredientId), MovementType(request.Type), Conversions.FromTimestamp(request.From),
            Conversions.FromTimestamp(request.To), size == 0 ? 50 : size, Conversions.OptionalUuid(request.PageToken)), context.CancellationToken);
        OperationsGrpcExtensions.NoStore(context);
        var response = new V1.ListStockMovementsResponse { NextPageToken = page.Next?.ToString() ?? string.Empty };
        response.Movements.AddRange(page.Movements.Select(Movement));
        return response;
    }
}

public sealed class RecipeGrpcService(CallerAuthenticator auth, ISender sender) : V1.RecipeService.RecipeServiceBase
{
    public override async Task<V1.PublishRecipeResponse> PublishRecipe(V1.PublishRecipeRequest request, ServerCallContext context)
    {
        await auth.CallerAsync(context, Csrf.Required);
        var recipe = await sender.Send(new PublishRecipe(Id(request.VariantId),
            [.. request.Lines.Select(l => new RecipeLineInput(Id(l.IngredientId), Milli(l.Quantity), Entered(l.Unit)))],
            Conversions.NonEmpty(request.IdempotencyKey)), context.CancellationToken);
        return new() { Recipe = Recipe(recipe) };
    }

    public override async Task<V1.GetRecipeResponse> GetRecipe(V1.GetRecipeRequest request, ServerCallContext context)
    {
        await auth.CallerAsync(context, Csrf.Required);
        var recipe = await sender.Send(new GetRecipe(Id(request.VariantId)), context.CancellationToken);
        OperationsGrpcExtensions.NoStore(context);
        return new() { Recipe = Recipe(recipe) };
    }
}

public sealed class ShiftGrpcService(CallerAuthenticator auth, ISender sender) : V1.ShiftService.ShiftServiceBase
{
    public override async Task<V1.OpenShiftResponse> OpenShift(V1.OpenShiftRequest request, ServerCallContext context)
    {
        await auth.CallerAsync(context, Csrf.Required);
        var shift = await sender.Send(new OpenShift(Id(request.BranchId), request.OpeningCashVnd, Conversions.NonEmpty(request.IdempotencyKey)),
            context.CancellationToken);
        return new() { Shift = Shift(shift) };
    }

    public override async Task<V1.GetCurrentShiftResponse> GetCurrentShift(V1.GetCurrentShiftRequest request, ServerCallContext context)
    {
        await auth.CallerAsync(context, Csrf.Required);
        var current = await sender.Send(new GetCurrentShift(Id(request.BranchId)), context.CancellationToken);
        OperationsGrpcExtensions.NoStore(context);
        return new() { Shift = current.Shift is { } shift ? Shift(shift) : null };
    }
}

public sealed class OrderGrpcService(CallerAuthenticator auth, ISender sender) : V1.OrderService.OrderServiceBase
{
    public override async Task<V1.CreateOrderResponse> CreateOrder(V1.CreateOrderRequest request, ServerCallContext context) =>
        new() { Order = await SendAsync(context, new CreateOrder(Id(request.BranchId), Conversions.NonEmpty(request.Label), Key(request.IdempotencyKey))) };

    public override async Task<V1.AddOrderLineResponse> AddOrderLine(V1.AddOrderLineRequest request, ServerCallContext context) =>
        new()
        {
            Order = await SendAsync(context, new AddOrderLine(Id(request.OrderId), Id(request.VariantId), request.Quantity,
                Conversions.NonEmpty(request.Note), Key(request.IdempotencyKey))),
        };

    public override async Task<V1.StartLinePreparationResponse> StartLinePreparation(V1.StartLinePreparationRequest request, ServerCallContext context) =>
        new() { Order = await SendAsync(context, new StartLinePreparation(Id(request.LineId), Key(request.IdempotencyKey))) };

    public override async Task<V1.MarkLinePreparedResponse> MarkLinePrepared(V1.MarkLinePreparedRequest request, ServerCallContext context) =>
        new() { Order = await SendAsync(context, new MarkLinePrepared(Id(request.LineId), Key(request.IdempotencyKey))) };

    public override async Task<V1.MarkLineServedResponse> MarkLineServed(V1.MarkLineServedRequest request, ServerCallContext context) =>
        new() { Order = await SendAsync(context, new MarkLineServed(Id(request.LineId), Key(request.IdempotencyKey))) };

    public override async Task<V1.GetOrderResponse> GetOrder(V1.GetOrderRequest request, ServerCallContext context)
    {
        await auth.CallerAsync(context, Csrf.Required);
        var order = await sender.Send(new GetOrder(Id(request.OrderId)), context.CancellationToken);
        OperationsGrpcExtensions.NoStore(context);
        return new() { Order = Order(order) };
    }

    public override async Task<V1.ListActiveOrdersResponse> ListActiveOrders(V1.ListActiveOrdersRequest request, ServerCallContext context)
    {
        await auth.CallerAsync(context, Csrf.Required);
        var orders = await sender.Send(new ListActiveOrders(Id(request.BranchId)), context.CancellationToken);
        OperationsGrpcExtensions.NoStore(context);
        var response = new V1.ListActiveOrdersResponse();
        response.Orders.AddRange(orders.Select(Order));
        return response;
    }

    private static string? Key(string value) => Conversions.NonEmpty(value);

    private async Task<V1.Order> SendAsync(ServerCallContext context, Application.IAppCommand<OrderView> command)
    {
        await auth.CallerAsync(context, Csrf.Required);
        return Order(await sender.Send(command, context.CancellationToken));
    }
}

public sealed class PaymentGrpcService(CallerAuthenticator auth, ISender sender) : V1.PaymentService.PaymentServiceBase
{
    public override async Task<V1.CollectCashPaymentResponse> CollectCashPayment(V1.CollectCashPaymentRequest request, ServerCallContext context)
    {
        await auth.CallerAsync(context, Csrf.Required);
        var payment = await sender.Send(new CollectCashPayment(Id(request.OrderId), request.HasReceivedVnd ? request.ReceivedVnd : null,
            Conversions.NonEmpty(request.IdempotencyKey)), context.CancellationToken);
        return new() { Payment = Payment(payment) };
    }
}

public sealed class ReportGrpcService(CallerAuthenticator auth, ISender sender) : V1.ReportService.ReportServiceBase
{
    public override async Task<V1.GetDailyFiguresResponse> GetDailyFigures(V1.GetDailyFiguresRequest request, ServerCallContext context)
    {
        await auth.CallerAsync(context, Csrf.Required);
        var figures = await sender.Send(new GetDailyFigures(Id(request.BranchId), Date(request.BusinessDate)), context.CancellationToken);
        OperationsGrpcExtensions.NoStore(context);
        return new() { Figures = Figures(figures) };
    }
}

public static class OperationsGrpcExtensions
{
    public static IEndpointRouteBuilder MapOperationsGrpc(this IEndpointRouteBuilder endpoints)
    {
        endpoints.MapGrpcService<BranchGrpcService>();
        endpoints.MapGrpcService<MenuGrpcService>();
        endpoints.MapGrpcService<InventoryGrpcService>();
        endpoints.MapGrpcService<RecipeGrpcService>();
        endpoints.MapGrpcService<ShiftGrpcService>();
        endpoints.MapGrpcService<OrderGrpcService>();
        endpoints.MapGrpcService<PaymentGrpcService>();
        endpoints.MapGrpcService<ReportGrpcService>();
        endpoints.MapGrpcService<OperationalAuditGrpcService>();
        return endpoints;
    }

    /// <summary>Branch operations data is per caller and changes by the minute; no cache may keep it.</summary>
    internal static void NoStore(ServerCallContext context) => context.GetHttpContext().Response.Headers.CacheControl = "no-store";
}
