using System.Net;
using System.Text.Json;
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
public sealed partial class TransportTests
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
    public async Task Branch_changes_and_their_audit_over_the_wire()
    {
        await using var h = await OperationsHost.StartAsync(realPolicy: true, listen: true);
        var (channel, browser) = Connect(h);
        using var _ = channel;
        var admin = Session(h.AdminToken!);
        var branches = new BranchService.BranchServiceClient(browser);
        var audit = new OperationalAuditService.OperationalAuditServiceClient(browser);

        var branch = (await branches.CreateBranchAsync(new CreateBranchRequest { Code = "Q1", Name = "Vietstar Q1", Address = "12 Lê Lợi" }, admin, cancellationToken: Ct)).Branch;
        var edited = (await branches.UpdateBranchAsync(new UpdateBranchRequest
        {
            BranchId = branch.Id,
            Name = "Vietstar Bến Thành",
            Address = "12 Lê Lợi",
            ExpectedVersion = branch.Version,
        }, admin, cancellationToken: Ct)).Branch;
        Assert.Equal(("Vietstar Bến Thành", branch.Version + 1), (edited.Name, edited.Version));
        // A stale version is ABORTED, a second deactivation FAILED_PRECONDITION.
        Assert.Equal(StatusCode.Aborted, await CodeAsync(async () => await branches.UpdateBranchAsync(new UpdateBranchRequest
        {
            BranchId = branch.Id,
            Name = "Khác",
            Address = "12 Lê Lợi",
            ExpectedVersion = branch.Version,
        }, admin, cancellationToken: Ct)));
        var activity = await branches.GetBranchActivityAsync(new GetBranchActivityRequest { BranchId = branch.Id }, admin, cancellationToken: Ct);
        Assert.Equal((false, 0), (activity.OpenShift, activity.UnfinishedOrders));
        var inactive = (await branches.DeactivateBranchAsync(new DeactivateBranchRequest { BranchId = branch.Id, ExpectedVersion = edited.Version }, admin, cancellationToken: Ct)).Branch;
        Assert.False(inactive.Active);
        Assert.Equal(StatusCode.FailedPrecondition, await CodeAsync(async () => await branches.DeactivateBranchAsync(
            new DeactivateBranchRequest { BranchId = branch.Id, ExpectedVersion = inactive.Version }, admin, cancellationToken: Ct)));
        Assert.True((await branches.ReactivateBranchAsync(new ReactivateBranchRequest { BranchId = branch.Id, ExpectedVersion = inactive.Version }, admin, cancellationToken: Ct)).Branch.Active);

        var page = await audit.ListOperationalAuditAsync(new ListOperationalAuditRequest { BranchId = branch.Id, PageSize = 2 }, admin, cancellationToken: Ct);
        Assert.Equal(["operations.branch.reactivated", "operations.branch.deactivated"], page.Records.Select(r => r.Action));
        Assert.Equal(("Root Admin", "succeeded", branch.Id), (page.Records[0].ActorName, page.Records[0].Outcome, page.Records[0].BranchId));
        Assert.NotEmpty(page.NextPageToken);
        var rest = await audit.ListOperationalAuditAsync(new ListOperationalAuditRequest { BranchId = branch.Id, PageSize = 2, PageToken = page.NextPageToken }, admin, cancellationToken: Ct);
        Assert.Equal(["operations.branch.updated", "operations.branch.created"], rest.Records.Select(r => r.Action));
        Assert.Equal("Vietstar Q1", JsonElement.Parse(rest.Records[0].DetailJson).GetProperty("name").GetProperty("before").GetString());
        foreach (var day in new[] { "19-12-2026", "2026-02-29", "0001-01-01", "9999-12-31" })
        {
            Assert.Equal(StatusCode.InvalidArgument, await CodeAsync(async () => await audit.ListOperationalAuditAsync(
                new ListOperationalAuditRequest { FromDate = day }, admin, cancellationToken: Ct)));
            Assert.Equal(StatusCode.InvalidArgument, await CodeAsync(async () => await audit.ListOperationalAuditAsync(
                new ListOperationalAuditRequest { ToDate = day }, admin, cancellationToken: Ct)));
        }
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
    public async Task Menu_branch_values_and_tables_over_the_wire()
    {
        // Increment 06.3: modifiers, a branch price (set, then removed with an absent price_vnd), sold-out marks, a line
        // with a modifier and tables.
        await using var h = await OperationsHost.StartAsync(realPolicy: true, listen: true);
        var (channel, browser) = Connect(h);
        using var _ = channel;
        var admin = Session(h.AdminToken!);
        var demo = await Demo.BuildAsync(h);
        var (branch, medium) = (demo.Branch.Id.ToString(), demo.Medium.Id.ToString());
        var menu = new MenuService.MenuServiceClient(browser);
        var branches = new BranchService.BranchServiceClient(browser);
        var orders = new OrderService.OrderServiceClient(browser);

        var group = (await menu.CreateModifierGroupAsync(new CreateModifierGroupRequest
        {
            Name = "Topping",
            MaxSelected = 2,
            Modifiers = { new ModifierInput { Name = "Trân châu", PriceVnd = 7_000 } },
        }, admin, cancellationToken: Ct)).Group;
        var item = (await menu.SetItemModifierGroupsAsync(new SetItemModifierGroupsRequest
        {
            ItemId = demo.Coffee.Id.ToString(),
            GroupIds = { group.Id },
            ExpectedVersion = demo.Coffee.Version,
        }, admin, cancellationToken: Ct)).Item;
        Assert.Equal([group.Id], item.ModifierGroupIds);
        var settings = (await menu.SetBranchVariantPriceAsync(new SetBranchVariantPriceRequest { BranchId = branch, VariantId = medium, PriceVnd = 31_000 },
            admin, cancellationToken: Ct)).Settings;
        Assert.Equal(31_000, Assert.Single(settings.Prices).PriceVnd);
        var posItem = (await menu.GetBranchMenuAsync(new GetBranchMenuRequest { BranchId = branch }, admin, cancellationToken: Ct)).Menu.Categories[0].Items[0];
        Assert.Equal((31_000L, "Trân châu", false), (posItem.Variants[0].PriceVnd, posItem.ModifierGroups[0].Modifiers[0].Name, posItem.SoldOut));

        await new ShiftService.ShiftServiceClient(browser).OpenShiftAsync(new OpenShiftRequest { BranchId = branch }, admin, cancellationToken: Ct);
        var order = (await orders.CreateOrderAsync(new CreateOrderRequest { BranchId = branch }, admin, cancellationToken: Ct)).Order;
        order = (await orders.AddOrderLineAsync(new AddOrderLineRequest
        {
            OrderId = order.Id,
            VariantId = medium,
            Quantity = 1,
            ModifierIds = { group.Modifiers[0].Id },
        }, admin, cancellationToken: Ct)).Order;
        Assert.Equal((38_000L, "Trân châu"), (order.Lines[0].UnitPriceVnd, order.Lines[0].Modifiers[0].Name));

        settings = (await menu.SetBranchVariantPriceAsync(new SetBranchVariantPriceRequest { BranchId = branch, VariantId = medium }, admin, cancellationToken: Ct)).Settings;
        Assert.Empty(settings.Prices);
        settings = (await menu.SetBranchItemSoldOutAsync(new SetBranchItemSoldOutRequest { BranchId = branch, ItemId = item.Id, SoldOut = true },
            admin, cancellationToken: Ct)).Settings;
        Assert.True(settings.Items[0].SoldOut);
        Assert.Equal(StatusCode.FailedPrecondition, await CodeAsync(async () => await orders.AddOrderLineAsync(
            new AddOrderLineRequest { OrderId = order.Id, VariantId = medium, Quantity = 1 }, admin, cancellationToken: Ct)));

        var table = (await branches.CreateTableAsync(new CreateTableRequest { BranchId = branch, Code = "B4" }, admin, cancellationToken: Ct)).Table;
        Assert.Equal(StatusCode.AlreadyExists, await CodeAsync(async () =>
            await branches.CreateTableAsync(new CreateTableRequest { BranchId = branch, Code = "B4" }, admin, cancellationToken: Ct)));
        await branches.SetTableActiveAsync(new SetTableActiveRequest { TableId = table.Id, ExpectedVersion = table.Version }, admin, cancellationToken: Ct);
        var tables = (await branches.ListTablesAsync(new ListTablesRequest { BranchId = branch }, admin, cancellationToken: Ct)).Tables;
        Assert.Equal(("B4", false), (tables.Single().Code, tables.Single().Active));
    }

    [Fact]
    public async Task Ingredients_and_recipes_over_the_wire()
    {
        // Increment 06.3: a semi-finished ingredient with a pack unit received by the pack, a recipe with packaging for
        // takeaway only, a modifier recipe and a branch recipe with its history.
        await using var h = await OperationsHost.StartAsync(realPolicy: true, listen: true);
        var (channel, browser) = Connect(h);
        using var _ = channel;
        var admin = Session(h.AdminToken!);
        var demo = await Demo.BuildAsync(h);
        var (branch, medium) = (demo.Branch.Id.ToString(), demo.Medium.Id.ToString());
        var inventory = new InventoryService.InventoryServiceClient(browser);
        var recipes = new RecipeService.RecipeServiceClient(browser);

        var syrup = (await inventory.CreateIngredientAsync(new CreateIngredientRequest
        {
            Name = "Siro đường",
            BaseUnit = V1.BaseUnit.Millilitre,
            Kind = V1.IngredientKind.SemiFinished,
        }, admin, cancellationToken: Ct)).Ingredient;
        Assert.Equal(V1.IngredientKind.SemiFinished, syrup.Kind);
        Assert.Equal(StatusCode.InvalidArgument, await CodeAsync(async () => await inventory.UpdateIngredientAsync(new UpdateIngredientRequest
        {
            IngredientId = syrup.Id,
            Name = syrup.Name,
            BaseUnit = V1.BaseUnit.Millilitre,
            ExpectedVersion = syrup.Version,
        }, admin, cancellationToken: Ct)));
        syrup = (await inventory.UpdateIngredientAsync(new UpdateIngredientRequest
        {
            IngredientId = syrup.Id,
            Name = "Siro đường nâu",
            Kind = V1.IngredientKind.SemiFinished,
            BaseUnit = V1.BaseUnit.Millilitre,
            ExpectedVersion = syrup.Version,
        }, admin, cancellationToken: Ct)).Ingredient;
        var raw = (await inventory.CreateIngredientAsync(new CreateIngredientRequest { Name = "Ống hút", BaseUnit = V1.BaseUnit.Piece, Kind = V1.IngredientKind.Raw },
            admin, cancellationToken: Ct)).Ingredient;
        Assert.Equal(V1.IngredientKind.Raw, raw.Kind);
        syrup = (await inventory.SetIngredientPackUnitsAsync(new SetIngredientPackUnitsRequest
        {
            IngredientId = syrup.Id,
            PackUnits = { new V1.PackUnitChange { Name = "Chai", Factor = new V1.Quantity { Milli = 750_000 }, Active = true } },
            ExpectedVersion = syrup.Version,
        }, admin, cancellationToken: Ct)).Ingredient;
        var movement = (await inventory.ReceiveStockAsync(new ReceiveStockRequest
        {
            BranchId = branch,
            IngredientId = syrup.Id,
            Quantity = new V1.Quantity { Milli = 2_000 },
            Unit = V1.EnteredUnit.Millilitre,
            UnitCost = new V1.UnitCost { MicroVnd = 75_000_000_000 },
            ReceivedAt = Google.Protobuf.WellKnownTypes.Timestamp.FromDateTimeOffset(h.Clock.UtcNow),
            PackUnitId = syrup.PackUnits[0].Id,
        }, admin, cancellationToken: Ct)).Movement;
        Assert.Equal((1_500_000L, 750_000L, V1.EnteredUnit.Unspecified), (movement.Quantity.Milli, movement.PackFactor.Milli, movement.EnteredUnit));
        var listed = (await inventory.ListIngredientsAsync(new ListIngredientsRequest(), admin, cancellationToken: Ct)).Ingredients.Single(i => i.Id == syrup.Id);
        Assert.Equal(("Siro đường nâu", "Chai"), (listed.Name, listed.PackUnits.Single().Name));
        var movements = (await inventory.ListStockMovementsAsync(new ListStockMovementsRequest { BranchId = branch, IngredientId = syrup.Id },
            admin, cancellationToken: Ct)).Movements;
        Assert.Equal(syrup.PackUnits[0].Id, movements.Single().PackUnitId);

        var recipe = (await recipes.PublishRecipeAsync(new PublishRecipeRequest
        {
            VariantId = medium,
            Lines =
            {
                new V1.RecipeLineInput { IngredientId = demo.Beans.Id.ToString(), Quantity = new V1.Quantity { Milli = 18_000 }, Unit = V1.EnteredUnit.Gram },
                new RecipeLineInput
                {
                    IngredientId = demo.Cup.Id.ToString(),
                    Quantity = new V1.Quantity { Milli = 1_000 },
                    Unit = V1.EnteredUnit.Piece,
                    ServiceModes = { V1.ServiceMode.Takeaway, V1.ServiceMode.Delivery },
                },
                new V1.RecipeLineInput
                {
                    IngredientId = demo.Milk.Id.ToString(),
                    Quantity = new V1.Quantity { Milli = 30_000 },
                    Unit = V1.EnteredUnit.Millilitre,
                    ServiceModes = { V1.ServiceMode.DineIn },
                },
            },
        }, admin, cancellationToken: Ct)).Recipe;
        Assert.Equal(recipe.Id, (await recipes.GetRecipeAsync(new GetRecipeRequest { VariantId = medium }, admin, cancellationToken: Ct)).Recipe.Id);
        Assert.Equal(StatusCode.InvalidArgument, await CodeAsync(async () => await recipes.PublishRecipeAsync(new PublishRecipeRequest
        {
            VariantId = medium,
            Lines =
            {
                new V1.RecipeLineInput
                {
                    IngredientId = demo.Beans.Id.ToString(),
                    Quantity = new V1.Quantity { Milli = 18_000 },
                    Unit = V1.EnteredUnit.Gram,
                    ServiceModes = { V1.ServiceMode.Unspecified },
                },
            },
        }, admin, cancellationToken: Ct)));
        Assert.Empty(recipe.Lines[0].ServiceModes);
        Assert.Equal([V1.ServiceMode.Takeaway, V1.ServiceMode.Delivery], recipe.Lines[1].ServiceModes);

        var group = (await new MenuService.MenuServiceClient(browser).CreateModifierGroupAsync(new CreateModifierGroupRequest
        {
            Name = "Ngọt",
            MaxSelected = 1,
            Modifiers = { new ModifierInput { Name = "Thêm siro", PriceVnd = 2_000 } },
        }, admin, cancellationToken: Ct)).Group;
        var modifierRecipe = (await recipes.PublishModifierRecipeAsync(new PublishModifierRecipeRequest
        {
            ModifierId = group.Modifiers[0].Id,
            Lines = { new V1.RecipeLineInput { IngredientId = syrup.Id, Quantity = new V1.Quantity { Milli = 15_000 }, Unit = V1.EnteredUnit.Millilitre } },
        }, admin, cancellationToken: Ct)).Recipe;
        Assert.Equal((group.Modifiers[0].Id, string.Empty), (modifierRecipe.ModifierId, modifierRecipe.VariantId));
        var byModifier = await recipes.GetRecipeHistoryAsync(new GetRecipeHistoryRequest { Subject = new V1.RecipeSubject { ModifierId = group.Modifiers[0].Id } },
            admin, cancellationToken: Ct);
        Assert.Equal(modifierRecipe.Id, byModifier.Effective.Id);

        var subject = new V1.RecipeSubject { VariantId = medium };
        var own = (await recipes.PublishBranchRecipeAsync(new PublishBranchRecipeRequest
        {
            BranchId = branch,
            Subject = subject,
            Lines = { new V1.RecipeLineInput { IngredientId = demo.Beans.Id.ToString(), Quantity = new V1.Quantity { Milli = 20_000 }, Unit = V1.EnteredUnit.Gram } },
        }, admin, cancellationToken: Ct)).Recipe;
        Assert.Equal((branch, 1), (own.BranchId, own.Version));
        var atBranch = await recipes.GetBranchRecipeAsync(new GetBranchRecipeRequest { BranchId = branch, Subject = subject }, admin, cancellationToken: Ct);
        Assert.Equal((own.Id, own.Id), (atBranch.Versions.Single().Id, atBranch.Effective.Id));
        // AC-US-POS-011-04: the screen names the current recipes that keep an ingredient active.
        var use = await inventory.GetIngredientUseAsync(new GetIngredientUseRequest { IngredientId = demo.Beans.Id.ToString() }, admin, cancellationToken: Ct);
        Assert.True(use.Used);
        Assert.Contains($"{demo.Coffee.Name} M ({demo.Branch.Code})", use.CurrentRecipes);
        Assert.Contains("Thêm siro", (await inventory.GetIngredientUseAsync(new GetIngredientUseRequest { IngredientId = syrup.Id }, admin, cancellationToken: Ct))
            .CurrentRecipes);
        Assert.Equal(StatusCode.NotFound, await CodeAsync(async () =>
            await inventory.GetIngredientUseAsync(new GetIngredientUseRequest { IngredientId = Guid.NewGuid().ToString() }, admin, cancellationToken: Ct)));
        var withdrawn = (await recipes.WithdrawBranchRecipeAsync(new WithdrawBranchRecipeRequest { BranchId = branch, Subject = subject, ExpectedVersion = 1 },
            admin, cancellationToken: Ct)).Recipe;
        Assert.NotNull(withdrawn.WithdrawnAt);
        var history = await recipes.GetRecipeHistoryAsync(new GetRecipeHistoryRequest { Subject = subject }, admin, cancellationToken: Ct);
        Assert.Equal([recipe.Version, recipe.Version - 1], history.Versions.Select(v => v.Version));
        Assert.Equal(recipe.Id, history.Effective.Id);
        Assert.Equal(StatusCode.InvalidArgument, await CodeAsync(async () =>
            await recipes.GetRecipeHistoryAsync(new GetRecipeHistoryRequest(), admin, cancellationToken: Ct)));
        Assert.Equal(StatusCode.FailedPrecondition, await CodeAsync(async () => await inventory.SetIngredientActiveAsync(
            new SetIngredientActiveRequest { IngredientId = demo.Beans.Id.ToString(), ExpectedVersion = demo.Beans.Version }, admin, cancellationToken: Ct)));
        // Activating an active ingredient changes nothing.
        var unchanged = (await inventory.SetIngredientActiveAsync(
            new SetIngredientActiveRequest { IngredientId = raw.Id, Active = true, ExpectedVersion = raw.Version }, admin, cancellationToken: Ct)).Ingredient;
        Assert.Equal(raw.Version, unchanged.Version);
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
