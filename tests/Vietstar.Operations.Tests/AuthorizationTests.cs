using Mediator;
using Vietstar.Application;
using Vietstar.Operations.Branches;
using Vietstar.Operations.Branches.Features;
using Vietstar.Operations.Inventory.Features;
using Vietstar.Operations.Menu.Features;
using Vietstar.Operations.Payments.Features;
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
    private sealed record Fixture(Demo Demo, OrderView Order, DateOnly Date)
    {
        public Guid Branch => Demo.Branch.Id;
        public Guid Line => Order.Lines[0].Id;
    }

    /// <summary>Each request of the module, valid as input, with the one permission it needs.</summary>
    private static (string Permission, IMessage Request)[] Cases(Fixture f, DateTimeOffset now) =>
    [
        (P.BranchesManage, new CreateBranch("Q9", "Vietstar Q9", "1 Lê Lợi")),
        (P.BranchesRead, new ListBranches()),
        (P.MenuManage, new CreateMenuCategory("Trà")),
        (P.MenuManage, new CreateMenuItem(Guid.NewGuid(), "Trà đào", [new("M", 30_000)])),
        (P.MenuRead, new GetMenu()),
        (P.BranchMenuManage, new ListBranchMenuItem(f.Branch, f.Demo.Coffee.Id)),
        (P.MenuRead, new GetBranchMenu(f.Branch)),
        (P.IngredientsManage, new CreateIngredient("Đường", BaseUnit.Gram)),
        (P.IngredientsRead, new ListIngredients()),
        (P.StockReceive, new ReceiveStock(f.Branch, f.Demo.Beans.Id, 1_000, EnteredUnit.Gram, 0, now, null, null)),
        (P.StockRead, new ListStockBalances(f.Branch)),
        (P.StockRead, new ListStockMovements(f.Branch, f.Demo.Beans.Id)),
        (P.RecipesManage, new PublishRecipe(f.Demo.Medium.Id, [new(f.Demo.Beans.Id, 1_000, EnteredUnit.Gram)])),
        (P.RecipesRead, new GetRecipe(f.Demo.Medium.Id)),
        (P.ShiftsOpen, new OpenShift(f.Branch, 0)),
        (P.ShiftsRead, new GetCurrentShift(f.Branch)),
        (P.OrdersCreate, new CreateOrder(f.Branch, null)),
        (P.OrdersCreate, new AddOrderLine(f.Order.Id, f.Demo.Medium.Id, 1, null)),
        (P.OrdersPrepare, new StartLinePreparation(f.Line)),
        (P.OrdersPrepare, new MarkLinePrepared(f.Line)),
        (P.OrdersPrepare, new MarkLineServed(f.Line)),
        (P.OrdersRead, new GetOrder(f.Order.Id)),
        (P.OrdersRead, new ListActiveOrders(f.Branch)),
        (P.PaymentsCollect, new CollectCashPayment(f.Order.Id, null)),
        (P.ReportsSales, new GetDailyFigures(f.Branch, f.Date)),
    ];

    private static async Task<Fixture> FixtureAsync(OperationsHost h)
    {
        var demo = await Demo.BuildAsync(h, stocked: true);
        await h.SendAsync<ShiftView>(new OpenShift(demo.Branch.Id, 0));
        var order = await h.SendAsync<OrderView>(new CreateOrder(demo.Branch.Id, null));
        order = await h.SendAsync<OrderView>(new AddOrderLine(order.Id, demo.Medium.Id, 1, null));
        return new Fixture(demo, order, BusinessDate.Of(h.Clock.UtcNow));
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
    public async Task A_grant_at_another_branch_reaches_nothing_and_a_branch_grant_no_company_lookup()
    {
        // Global grants only until 06.2 (implementation plan 06.1, section 6): a grant at branch B never reaches a request
        // about branch A, and the company-wide lookups (the branch, menu and ingredient lists) need a Global grant, so a
        // Branch grant loads none of them even at its own branch. Branch-filtered lookups arrive with DISC-10.
        await using var h = await OperationsHost.StartAsync();
        var f = await FixtureAsync(h);
        var other = await h.SendAsync<BranchView>(new CreateBranch("Q2", "Vietstar Quận 2", "1 Nguyễn Huệ"));
        var atOther = await h.StaffAsync("staff.other", AccessScope.Branch(other.Id), [.. OperationsPermissions.All]);
        var atOwn = await h.StaffAsync("staff.own", AccessScope.Branch(f.Branch), [.. OperationsPermissions.All]);
        foreach (var (permission, request) in Cases(f, h.Clock.UtcNow))
        {
            var name = request.GetType().Name;
            var code = await h.FailureOfAsync(request, atOther);
            Assert.True(code == ErrorCode.PermissionDenied, $"{name} with {permission} at another branch: {code}");
            if (request is ICompanyRequest)
            {
                code = await h.FailureOfAsync(request, atOwn);
                Assert.True(code == ErrorCode.PermissionDenied, $"{name} with {permission} at the branch: {code}");
            }
        }
        Assert.Equal(f.Order, await h.SendAsync<OrderView>(new GetOrder(f.Order.Id)));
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
            Assert.Equal(ErrorCode.PermissionDenied, await h.FailureOfAsync(request, service));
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
