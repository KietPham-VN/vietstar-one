using System.Net;
using Grpc.Core;
using Grpc.Core.Interceptors;
using Grpc.Net.Client;
using Grpc.Net.Client.Web;
using Vietstar.Identity.Sessions;
using Vietstar.Operations.Tests.Support;
using Vietstar.Operations.V1;
using Vietstar.Transport.Grpc;

namespace Vietstar.Operations.Tests;

/// <summary>
/// The slice over the real gRPC-Web listener, as the browser application calls it: session cookie and CSRF token,
/// the identity module's own policy and sessions, PostgreSQL. Quantities travel as scaled integers (ADR 0013).
/// </summary>
public sealed class TransportTests
{
    private const string Origin = "http://localhost:4200";

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private static Metadata Session(SecretToken token) => new()
    {
        { "cookie", $"{WebSecurity.SecureCookie}={token.Value}" },
        { WebSecurity.CsrfHeader, token.CsrfToken() },
    };

    private static async Task<StatusCode> CodeAsync(Func<Task> call) => (await Assert.ThrowsAsync<RpcException>(call)).StatusCode;

    private static (GrpcChannel Channel, CallInvoker Browser) Connect(OperationsHost host)
    {
        var channel = GrpcChannel.ForAddress(host.HttpAddress!, new GrpcChannelOptions
        {
            HttpHandler = new GrpcWebHandler(GrpcWebMode.GrpcWeb, new SocketsHttpHandler { UseCookies = false }),
            HttpVersion = HttpVersion.Version11,
        });
        return (channel, channel.Intercept(metadata =>
        {
            var headers = new Metadata { { "origin", Origin } };
            foreach (var entry in metadata)
            {
                headers.Add(entry);
            }
            return headers;
        }));
    }

    [Fact]
    public async Task One_coffee_sale_over_the_wire()
    {
        await using var h = await OperationsHost.StartAsync(realPolicy: true, listen: true);
        var (channel, browser) = Connect(h);
        using var _ = channel;
        var admin = Session(h.AdminToken!);
        var branches = new BranchService.BranchServiceClient(browser);
        var menu = new MenuService.MenuServiceClient(browser);
        var inventory = new InventoryService.InventoryServiceClient(browser);
        var recipes = new RecipeService.RecipeServiceClient(browser);
        var shifts = new ShiftService.ShiftServiceClient(browser);
        var orders = new OrderService.OrderServiceClient(browser);
        var payments = new PaymentService.PaymentServiceClient(browser);
        var reports = new ReportService.ReportServiceClient(browser);

        // No session, no access.
        Assert.Equal(StatusCode.Unauthenticated, await CodeAsync(async () => await branches.ListBranchesAsync(new ListBranchesRequest(), cancellationToken: Ct)));

        var branch = (await branches.CreateBranchAsync(new CreateBranchRequest { Code = "Q1", Name = "Vietstar Q1", Address = "12 Lê Lợi" }, admin, cancellationToken: Ct)).Branch;
        var category = (await menu.CreateMenuCategoryAsync(new CreateMenuCategoryRequest { Name = "Cà phê" }, admin, cancellationToken: Ct)).Category;
        var item = (await menu.CreateMenuItemAsync(new CreateMenuItemRequest
        {
            CategoryId = category.Id,
            Name = "Cà phê sữa đá",
            Variants = { new VariantInput { Name = "M", PriceVnd = 29_000 } },
        }, admin, cancellationToken: Ct)).Item;
        var beans = (await inventory.CreateIngredientAsync(new CreateIngredientRequest { Name = "Cà phê hạt", BaseUnit = V1.BaseUnit.Gram }, admin, cancellationToken: Ct)).Ingredient;
        // 0.018 kg is entered and stored as 18 g, exactly.
        var recipe = (await recipes.PublishRecipeAsync(new PublishRecipeRequest
        {
            VariantId = item.Variants[0].Id,
            Lines = { new RecipeLineInput { IngredientId = beans.Id, Quantity = new V1.Quantity { Milli = 18 }, Unit = V1.EnteredUnit.Kilogram } },
        }, admin, cancellationToken: Ct)).Recipe;
        Assert.Equal(18_000, recipe.Lines[0].Quantity.Milli);
        await menu.ListBranchMenuItemAsync(new ListBranchMenuItemRequest { BranchId = branch.Id, ItemId = item.Id }, admin, cancellationToken: Ct);

        // 0.1 kg received three times is 300 g, not 300.00000000000006 g.
        for (var i = 0; i < 3; i++)
        {
            await inventory.ReceiveStockAsync(new ReceiveStockRequest
            {
                BranchId = branch.Id,
                IngredientId = beans.Id,
                Quantity = new V1.Quantity { Milli = 100 },
                Unit = V1.EnteredUnit.Kilogram,
                UnitCost = new V1.UnitCost { MicroVnd = 250_000_000_000 },
                ReceivedAt = Conversions.ToTimestamp(h.Clock.UtcNow),
            }, admin, cancellationToken: Ct);
        }
        using (var call = inventory.ListStockBalancesAsync(new ListStockBalancesRequest { BranchId = branch.Id }, admin, cancellationToken: Ct))
        {
            Assert.Equal(300_000, Assert.Single((await call.ResponseAsync).Balances).Quantity.Milli);
            Assert.Equal("no-store", (await call.ResponseHeadersAsync).GetValue("cache-control"));
        }

        await shifts.OpenShiftAsync(new OpenShiftRequest { BranchId = branch.Id, OpeningCashVnd = 500_000 }, admin, cancellationToken: Ct);
        Assert.Equal(StatusCode.AlreadyExists,
            await CodeAsync(async () => await shifts.OpenShiftAsync(new OpenShiftRequest { BranchId = branch.Id }, admin, cancellationToken: Ct)));
        var order = (await orders.CreateOrderAsync(new CreateOrderRequest { BranchId = branch.Id }, admin, cancellationToken: Ct)).Order;
        order = (await orders.AddOrderLineAsync(new AddOrderLineRequest { OrderId = order.Id, VariantId = item.Variants[0].Id, Quantity = 2 }, admin, cancellationToken: Ct)).Order;
        var payment = (await payments.CollectCashPaymentAsync(new CollectCashPaymentRequest { OrderId = order.Id, ReceivedVnd = 100_000 }, admin, cancellationToken: Ct)).Payment;
        Assert.Equal((58_000L, 42_000L), (payment.AmountVnd, payment.ChangeVnd));
        order = (await orders.StartLinePreparationAsync(new StartLinePreparationRequest { LineId = order.Lines[0].Id }, admin, cancellationToken: Ct)).Order;
        Assert.Equal((LineStatus.Preparing, PaymentStatus.Paid), (order.Lines[0].Status, order.PaymentStatus));

        var figures = (await reports.GetDailyFiguresAsync(new GetDailyFiguresRequest { BranchId = branch.Id, BusinessDate = payment.BusinessDate }, admin, cancellationToken: Ct)).Figures;
        Assert.Equal((1, 58_000L, 58_000L, 0L, 558_000L), (figures.OrdersBooked, figures.CashCollectionsVnd, figures.PrepaymentsNotServedVnd, figures.GrossSalesVnd, figures.ExpectedDrawerCashVnd));
        Assert.Equal(300_000 - 36_000, figures.StockBalances.Single().Quantity.Milli);
    }

    [Fact]
    public async Task What_the_contract_cannot_mean_is_invalid()
    {
        await using var h = await OperationsHost.StartAsync(realPolicy: true, listen: true);
        var (channel, browser) = Connect(h);
        using var _ = channel;
        var admin = Session(h.AdminToken!);
        var inventory = new InventoryService.InventoryServiceClient(browser);
        var reports = new ReportService.ReportServiceClient(browser);
        var orders = new OrderService.OrderServiceClient(browser);

        Assert.Equal(StatusCode.InvalidArgument, await CodeAsync(async () =>
            await inventory.CreateIngredientAsync(new CreateIngredientRequest { Name = "Đường" }, admin, cancellationToken: Ct)));
        Assert.Equal(StatusCode.InvalidArgument, await CodeAsync(async () =>
            await orders.GetOrderAsync(new GetOrderRequest { OrderId = "not-a-uuid" }, admin, cancellationToken: Ct)));
        Assert.Equal(StatusCode.InvalidArgument, await CodeAsync(async () =>
            await reports.GetDailyFiguresAsync(new GetDailyFiguresRequest { BranchId = Guid.NewGuid().ToString(), BusinessDate = "20/12/2026" }, admin, cancellationToken: Ct)));
        Assert.Equal(StatusCode.InvalidArgument, await CodeAsync(async () =>
            await inventory.ReceiveStockAsync(new ReceiveStockRequest { BranchId = Guid.NewGuid().ToString(), IngredientId = Guid.NewGuid().ToString() }, admin, cancellationToken: Ct)));
    }
}
