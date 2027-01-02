using Mediator;
using Vietstar.Application;
using Vietstar.Operations.Branches;
using Vietstar.Operations.Audit.Features;
using Vietstar.Operations.Branches.Features;
using Vietstar.Operations.Inventory;
using Vietstar.Operations.Inventory.Features;
using Vietstar.Operations.Menu;
using Vietstar.Operations.Menu.Features;
using Vietstar.Operations.Payments.Features;
using Vietstar.Operations.Recipes;
using Vietstar.Operations.Recipes.Features;
using Vietstar.Operations.Reporting.Features;
using Vietstar.Operations.Sales;
using Vietstar.Operations.Sales.Features;
using Vietstar.Operations.Shifts;
using Vietstar.Operations.Shifts.Features;
using Vietstar.Operations.Tests.Support;
using Vietstar.SharedKernel;
using P = Vietstar.Operations.OperationsPermissions;

namespace Vietstar.Operations.Tests;

/// <summary>
/// Every request of the module needs exactly its permission (ADR 0014), staff principals only, and every command
/// appends one audit record in its own transaction (AC-US-POS-068-01, 068-02).
/// </summary>
public sealed class AuthorizationTests
{
    private sealed record Fixture(Demo Demo, OrderView Order, DateOnly Date, ModifierGroupView Group, TableView Table)
    {
        public Guid Branch => Demo.Branch.Id;
        public Guid Line => Order.Lines[0].Id;
        public Guid Category => Demo.Coffee.CategoryId;
        public Guid Modifier => Group.Modifiers[0].Id;
    }

    /// <summary>Each request of the module, valid as input, with the one permission it needs.</summary>
    private static (string Permission, IMessage Request)[] Cases(Fixture f, DateTimeOffset now) =>
    [
        (P.BranchesManage, new CreateBranch("Q9", "Vietstar Q9", "1 Lê Lợi")),
        (P.BranchesRead, new ListBranches()),
        (P.BranchesManage, new UpdateBranch(f.Branch, "Vietstar Q1", "12 Lê Lợi", f.Demo.Branch.Version)),
        (P.BranchesManage, new DeactivateBranch(f.Branch, f.Demo.Branch.Version)),
        (P.BranchesManage, new ReactivateBranch(f.Branch, f.Demo.Branch.Version)),
        (P.BranchesManage, new GetBranchActivity(f.Branch)),
        (P.MenuManage, new CreateMenuCategory("Trà")),
        (P.MenuManage, new CreateMenuItem(Guid.NewGuid(), "Trà đào", [new("M", 30_000)])),
        (P.MenuManage, new UpdateMenuCategory(f.Category, "Cà phê", 1, 1)),
        (P.MenuManage, new SetMenuCategoryActive(f.Category, false, 1)),
        (P.MenuManage, new UpdateMenuItem(f.Demo.Coffee.Id, f.Category, "Cà phê", [new(f.Demo.Medium.Id, "M", 1, true), new(f.Demo.Large.Id, "L", 1, true)],
            f.Demo.Coffee.Version)),
        (P.MenuManage, new SetMenuItemActive(f.Demo.Coffee.Id, false, f.Demo.Coffee.Version)),
        (P.MenuManage, new CreateModifierGroup("Đá", 1, 1, [new("Ít đá", 0)])),
        (P.MenuManage, new UpdateModifierGroup(f.Group.Id, "Topping", 0, 1, [new(f.Modifier, "Trân châu", 1, true)], f.Group.Version)),
        (P.MenuManage, new SetModifierGroupActive(f.Group.Id, false, f.Group.Version)),
        (P.MenuManage, new SetItemModifierGroups(f.Demo.Coffee.Id, [f.Group.Id], f.Demo.Coffee.Version)),
        (P.MenuRead, new GetMenu()),
        (P.MenuRead, new ListMenuItems()),
        (P.MenuRead, new ListModifierGroups()),
        (P.BranchMenuManage, new ListBranchMenuItem(f.Branch, f.Demo.Coffee.Id)),
        (P.BranchMenuManage, new SetBranchVariantPrice(f.Branch, f.Demo.Medium.Id, 30_000)),
        (P.BranchMenuManage, new SetBranchItemSoldOut(f.Branch, f.Demo.Coffee.Id, true)),
        (P.BranchMenuManage, new SetBranchModifierSoldOut(f.Branch, f.Modifier, true)),
        (P.BranchMenuManage, new UnlistBranchMenuItem(f.Branch, f.Demo.Coffee.Id)),
        (P.MenuRead, new GetBranchMenuSettings(f.Branch)),
        (P.MenuRead, new ListBranchMenuItems(f.Branch)),
        (P.MenuRead, new ListBranchModifierGroups(f.Branch)),
        (P.MenuRead, new GetBranchMenu(f.Branch)),
        (P.TablesManage, new CreateTable(f.Branch, "B2")),
        (P.TablesManage, new UpdateTable(f.Table.Id, "B3", f.Table.Version)),
        (P.TablesManage, new SetTableActive(f.Table.Id, false, f.Table.Version)),
        (P.BranchesRead, new ListTables(f.Branch)),
        (P.IngredientsManage, new CreateIngredient("Đường", BaseUnit.Gram)),
        (P.IngredientsManage, new UpdateIngredient(f.Demo.Beans.Id, "Cà phê hạt", IngredientKind.Raw, BaseUnit.Gram, f.Demo.Beans.Version)),
        (P.IngredientsManage, new SetIngredientActive(f.Demo.Beans.Id, false, f.Demo.Beans.Version)),
        (P.IngredientsManage, new SetIngredientPackUnits(f.Demo.Beans.Id, [new(null, "Túi", 1_000_000)], f.Demo.Beans.Version)),
        (P.IngredientsRead, new ListIngredients()),
        (P.IngredientsRead, new GetIngredientUse(f.Demo.Beans.Id)),
        (P.AuditRead, new ListOperationalAudit()),
        (P.StockReceive, new ReceiveStock(f.Branch, f.Demo.Beans.Id, 1_000, EnteredUnit.Gram, 0, now, null, null)),
        (P.StockReceive, new RecordCoffeeBatch(f.Branch, f.Demo.Beans.Id, 40_000, f.Demo.Milk.Id, 90_000, "batch")),
        (P.StockRead, new ListStockBalances(f.Branch)),
        (P.StockRead, new ListStockMovements(f.Branch, f.Demo.Beans.Id)),
        (P.RecipesManage, new PublishRecipe(f.Demo.Medium.Id, [new(f.Demo.Beans.Id, 1_000, EnteredUnit.Gram)])),
        (P.RecipesManage, new PublishModifierRecipe(f.Modifier, [new(f.Demo.Beans.Id, 1_000, EnteredUnit.Gram)])),
        (P.RecipesManage, new PublishBranchRecipe(f.Branch, RecipeSubject.Variant(f.Demo.Medium.Id), [new(f.Demo.Beans.Id, 1_000, EnteredUnit.Gram)])),
        (P.RecipesManage, new WithdrawBranchRecipe(f.Branch, RecipeSubject.Variant(f.Demo.Medium.Id), 1)),
        (P.RecipesRead, new GetRecipe(f.Demo.Medium.Id)),
        (P.RecipesRead, new GetRecipeHistory(RecipeSubject.Variant(f.Demo.Medium.Id))),
        (P.RecipesRead, new GetBranchRecipe(f.Branch, RecipeSubject.Variant(f.Demo.Medium.Id))),
        (P.ShiftsOpen, new OpenShift(f.Branch, 0)),
        (P.ShiftsRead, new GetCurrentShift(f.Branch)),
        (P.OrdersCreate, new CreateOrder(f.Branch, null)),
        (P.OrdersCreate, new AddOrderLine(f.Order.Id, f.Demo.Medium.Id, 1, null)),
        (P.OrdersPrepare, new StartLinePreparation(f.Line)),
        (P.OrdersPrepare, new MarkLinePrepared(f.Line)),
        (P.OrdersPrepare, new MarkLineServed(f.Line)),
        (P.OrdersRead, new GetOrder(f.Order.Id)),
        (P.OrdersRead, new ListActiveOrders(f.Branch)),
        (P.OrdersRead, new ListOrders(f.Branch)),
        (P.PaymentsCollect, new CollectCashPayment(f.Order.Id, null)),
        (P.ReportsSales, new GetDailyFigures(f.Branch, f.Date)),
    ];

    private static async Task<Fixture> FixtureAsync(OperationsHost h)
    {
        var demo = await Demo.BuildAsync(h, stocked: true);
        await h.SendAsync<ShiftView>(new OpenShift(demo.Branch.Id, 0));
        var order = await h.SendAsync<OrderView>(new CreateOrder(demo.Branch.Id, null));
        order = await h.SendAsync<OrderView>(new AddOrderLine(order.Id, demo.Medium.Id, 1, null));
        var group = await h.SendAsync<ModifierGroupView>(new CreateModifierGroup("Topping", 0, 1, [new("Trân châu", 7_000)]));
        var table = await h.SendAsync<TableView>(new CreateTable(demo.Branch.Id, "B1"));
        return new Fixture(demo, order, BusinessDate.Of(h.Clock.UtcNow), group, table);
    }

    [Fact]
    public async Task Every_request_is_listed_here()
    {
        await using var h = await OperationsHost.StartAsync();
        var listed = Cases(await FixtureAsync(h), h.Clock.UtcNow).Select(c => c.Request.GetType()).ToHashSet();
        var requests = typeof(OperationsPermissions).Assembly.GetTypes()
            .Where(t => t.IsPublic && !t.IsAbstract && t.GetInterfaces().Any(i => i.IsGenericType
                && (i.GetGenericTypeDefinition() == typeof(IAppCommand<>) || i.GetGenericTypeDefinition() == typeof(IAppQuery<>))))
            .ToHashSet();
        Assert.Empty(requests.Except(listed).Select(t => t.Name));
    }

    [Fact]
    public async Task Company_only_permissions_guard_company_requests_only()
    {
        // The branch registry refuses these codes at a branch; that is right only while no branch request needs them.
        await using var h = await OperationsHost.StartAsync();
        var cases = Cases(await FixtureAsync(h), h.Clock.UtcNow);
        Assert.All(cases.Where(c => OperationsPermissions.CompanyOnly.Contains(c.Permission)), c => Assert.IsType<ICompanyRequest>(c.Request, exactMatch: false));
        Assert.All(cases.Where(c => c.Request is not ICompanyRequest), c => Assert.True(OperationsPermissions.Branchable(c.Permission), c.Permission));
    }

    [Fact]
    public async Task Every_request_is_refused_without_its_own_permission()
    {
        await using var h = await OperationsHost.StartAsync();
        var f = await FixtureAsync(h);
        // One Global holder per permission, holding every operations permission but that one.
        var lacking = new Dictionary<string, Actor>(StringComparer.Ordinal);
        foreach (var permission in OperationsPermissions.All)
        {
            lacking[permission] = await h.StaffAsync($"lacks.{permission}", AccessScope.Global, [.. OperationsPermissions.All.Where(p => p != permission)]);
        }
        foreach (var (permission, request) in Cases(f, h.Clock.UtcNow))
        {
            var code = await h.FailureOfAsync(request, lacking[permission]);
            Assert.True(code == ErrorCode.PermissionDenied, $"{request.GetType().Name} without {permission}: {code}");
        }
        Assert.Equal(f.Order, await h.SendAsync<OrderView>(new GetOrder(f.Order.Id)));
    }

    [Fact]
    public async Task Every_request_stays_inside_the_branches_of_its_grants()
    {
        // The isolation harness (ADR 0014; AC-US-POS-005-01, 005-02, 005-06; scenario 25). Each request is run by a holder
        // of every permission at another branch and by one at the request's own branch: a branch or resource request is
        // refused at the other branch and passes the check at its own; a company request needs Global and is refused to
        // both; an any-branch request serves both, its lists filtered to their branches. Nothing of the fixture changes.
        await using var h = await OperationsHost.StartAsync();
        var f = await FixtureAsync(h);
        var other = await h.SendAsync<BranchView>(new CreateBranch("Q2", "Vietstar Quận 2", "1 Nguyễn Huệ"));
        var atOther = await h.StaffAsync("staff.other", AccessScope.Branch(other.Id), [.. OperationsPermissions.All]);
        var atOwn = await h.StaffAsync("staff.own", AccessScope.Branch(f.Branch), [.. OperationsPermissions.All]);
        var cases = Cases(f, h.Clock.UtcNow);
        // At the other branch first: nothing of the fixture may change.
        foreach (var (permission, request) in cases)
        {
            var name = request.GetType().Name;
            var outcome = await Outcome(h, request, atOther);
            var expected = request is IAnyBranchRequest ? (ErrorCode?)null : ErrorCode.PermissionDenied;
            Assert.True(outcome == expected, $"{name} with {permission} at another branch: {outcome}");
        }
        Assert.Equal(f.Order, await h.SendAsync<OrderView>(new GetOrder(f.Order.Id)));
        Assert.Equal([other.Id], (await h.SendAsync<IReadOnlyList<BranchView>>(new ListBranches(), atOther)).Select(b => b.Id));
        // At the request's own branch: past the check, unless the request is company administration.
        foreach (var (permission, request) in cases)
        {
            var name = request.GetType().Name;
            var outcome = await Outcome(h, request, atOwn);
            switch (request)
            {
                case IBranchRequest or IBranchResourceRequest or IAnyBranchRequest:
                    Assert.True(outcome != ErrorCode.PermissionDenied, $"{name} with {permission} at its own branch: {outcome}");
                    break;
                case ICompanyRequest:
                    Assert.True(outcome == ErrorCode.PermissionDenied, $"{name} with {permission} at its own branch: {outcome}");
                    break;
                default:
                    Assert.Fail($"{name} declares no scope");
                    break;
            }
        }
        Assert.Equal([f.Branch], (await h.SendAsync<IReadOnlyList<BranchView>>(new ListBranches(), atOwn)).Select(b => b.Id));
    }

    /// <summary>The error a request ends with, or null when it succeeds.</summary>
    private static async Task<ErrorCode?> Outcome(OperationsHost h, IMessage request, Actor actor)
    {
        try
        {
            var response = request.GetType().GetInterfaces()
                .Single(i => i.IsGenericType && (i.GetGenericTypeDefinition() == typeof(IAppCommand<>) || i.GetGenericTypeDefinition() == typeof(IAppQuery<>)))
                .GetGenericArguments()[0];
            var send = typeof(OperationsHost).GetMethods().Single(m => m.Name == nameof(OperationsHost.SendAsync) && m.GetParameters().Length == 3);
            await (Task)send.MakeGenericMethod(response).Invoke(h, [request, actor, null])!;
            return null;
        }
        catch (VietstarException error)
        {
            return error.Code;
        }
    }

    [Fact]
    public async Task Anonymous_callers_and_services_are_refused_everywhere()
    {
        // ADR 0014: the module's requests are staff work; a service actor holds no operations duty.
        await using var h = await OperationsHost.StartAsync();
        var f = await FixtureAsync(h);
        var service = Actor.Service(PrincipalId.Generate());
        foreach (var (_, request) in Cases(f, h.Clock.UtcNow))
        {
            Assert.Equal(ErrorCode.Unauthenticated, await h.FailureOfAsync(request, Actor.Anonymous));
            // A keyed command needs a staff principal to scope its receipt before the authorizer runs.
            var serviceError = request is IIdempotentCommand { IdempotencyKey: not null }
                ? ErrorCode.Unauthenticated
                : ErrorCode.PermissionDenied;
            Assert.Equal(serviceError, await h.FailureOfAsync(request, service));
        }
    }

    [Fact]
    public async Task Each_command_appends_one_audit_record_and_a_replay_none()
    {
        // AC-US-POS-068-01: the actor, action and entity of each command, once.
        await using var h = await OperationsHost.StartAsync();
        var demo = await Demo.BuildAsync(h);
        await h.SendAsync<ShiftView>(new OpenShift(demo.Branch.Id, 0));
        var order = await h.SendAsync<OrderView>(new CreateOrder(demo.Branch.Id, null, "order-1"));
        await h.SendAsync<OrderView>(new CreateOrder(demo.Branch.Id, null, "order-1"));
        Assert.Equal(ErrorCode.Conflict, await h.FailureAsync<ShiftView>(new OpenShift(demo.Branch.Id, 0)));

        var actions = new List<string>();
        await using (var connection = new Npgsql.NpgsqlConnection(h.Database.ConnectionString))
        {
            await connection.OpenAsync(TestContext.Current.CancellationToken);
            await using var command = new Npgsql.NpgsqlCommand(
                "SELECT action FROM audit_records WHERE action LIKE 'operations.%' AND actor_id = $1 ORDER BY occurred_at, id", connection);
            command.Parameters.AddWithValue(h.AdminId.Value);
            await using var reader = await command.ExecuteReaderAsync(TestContext.Current.CancellationToken);
            while (await reader.ReadAsync(TestContext.Current.CancellationToken))
            {
                actions.Add(reader.GetString(0));
            }
        }
        Assert.Equal(
        [
            "operations.branch.created", "operations.menu_category.created", "operations.menu_item.created",
            "operations.ingredient.created", "operations.ingredient.created", "operations.ingredient.created", "operations.ingredient.created",
            "operations.recipe.published", "operations.recipe.published", "operations.branch_menu.item_listed",
            "operations.shift.opened", "operations.order.created",
        ], actions);
        Assert.Equal(1, await h.CountAsync("SELECT count(*) FROM audit_records WHERE resource_id = $1", order.Id));
    }
}
