using Mediator;
using Vietstar.Application;
using Vietstar.Identity.Domain;
using Vietstar.Identity.Features.AssignRole;
using Vietstar.Identity.Features.CreatePermissionGrant;
using Vietstar.Identity.Features.CreateRole;
using Vietstar.Identity.Features.RemoveRoleAssignment;
using Vietstar.Identity.Views;
using Vietstar.Operations.Branches;
using Vietstar.Operations.Branches.Features;
using Vietstar.Operations.Inventory;
using Vietstar.Operations.Inventory.Features;
using Vietstar.Operations.Menu;
using Vietstar.Operations.Menu.Features;
using Vietstar.Operations.Sales;
using Vietstar.Operations.Sales.Features;
using Vietstar.Operations.Shifts;
using Vietstar.Operations.Shifts.Features;
using Vietstar.Operations.Tests.Support;
using Vietstar.SharedKernel;
using P = Vietstar.Operations.OperationsPermissions;

namespace Vietstar.Operations.Tests;

/// <summary>
/// Branch-scoped access under the identity module's own policy (ADR 0014; US-POS-004, 005, 006; AC-US-POS-069-03): roles
/// are assigned at a branch with the existing role administration, the Operations registry decides which branches and
/// permissions a grant may name, and every request of a branch employee stays inside their branches.
/// </summary>
public sealed class BranchAccessTests
{
    private static readonly string[] Cashier = [P.BranchesRead, P.MenuRead, P.ShiftsRead, P.ShiftsOpen, P.OrdersRead, P.OrdersCreate, P.PaymentsCollect];
    private static readonly string[] Barista = [P.BranchesRead, P.OrdersRead, P.OrdersPrepare];

    private sealed record Staff(PrincipalId Id, Guid Session)
    {
        public Actor Actor => Actor.Principal(Id);
    }

    private static async Task<Staff> StaffAsync(OperationsHost h, string name)
    {
        var id = await h.UserAsync(name);
        return new Staff(id, await h.SessionAsync(id));
    }

    private static Task<RoleView> RoleAsync(OperationsHost h, string name, params string[] permissions) =>
        h.SendAsync<RoleView>(new CreateRole(name, name, permissions));

    private static Task<AssignmentView> AssignAsync(OperationsHost h, Staff staff, RoleView role, AccessScope scope) =>
        h.SendAsync<AssignmentView>(new AssignRole(staff.Id.Value, role.Id, scope, null));

    private static Task<T> As<T>(OperationsHost h, Staff staff, IMessage request) => h.SendAsync<T>(request, staff.Actor, staff.Session);

    private static Task<ErrorCode> RefusedAs(OperationsHost h, Staff staff, IMessage request) => h.FailureOfAsync(request, staff.Actor, staff.Session);

    [Fact]
    public async Task A_role_assigned_at_a_branch_works_there_and_nowhere_else()
    {
        // AC-US-POS-004-01, 005-01, 005-02, 005-05, 006-03.
        await using var h = await OperationsHost.StartAsync(realPolicy: true);
        var a = await Demo.BuildAsync(h, code: "QA");
        var b = await Demo.BuildAsync(h, code: "QB");
        await h.SendAsync<ShiftView>(new OpenShift(b.Branch.Id, 0));
        var orderOfB = await h.SendAsync<OrderView>(new CreateOrder(b.Branch.Id, null));
        var clerk = await StaffAsync(h, "clerk.qa");
        var assignment = await AssignAsync(h, clerk, await RoleAsync(h, "Thu ngân", Cashier), AccessScope.Branch(a.Branch.Id));
        Assert.Equal(AccessScope.Branch(a.Branch.Id), assignment.Scope);

        // Work at A, with the lookups the counter makes: the branch list (A only) and the menu.
        Assert.Equal([a.Branch.Id], (await As<IReadOnlyList<BranchView>>(h, clerk, new ListBranches())).Select(x => x.Id));
        await As<BranchMenuView>(h, clerk, new GetBranchMenu(a.Branch.Id));
        await As<MenuView>(h, clerk, new GetMenu());
        await As<ShiftView>(h, clerk, new OpenShift(a.Branch.Id, 100_000));
        var order = await As<OrderView>(h, clerk, new CreateOrder(a.Branch.Id, null));
        await As<OrderView>(h, clerk, new AddOrderLine(order.Id, a.Medium.Id, 1, null));

        // Nothing of B: its shift, its menu, a new order there, or an order of B named by identifier.
        IMessage[] atB =
        [
            new GetCurrentShift(b.Branch.Id), new GetBranchMenu(b.Branch.Id), new CreateOrder(b.Branch.Id, null),
            new OpenShift(b.Branch.Id, 0), new GetOrder(orderOfB.Id), new AddOrderLine(orderOfB.Id, b.Medium.Id, 1, null),
            new ListActiveOrders(b.Branch.Id), new ListOrders(b.Branch.Id),
        ];
        foreach (var request in atB)
        {
            Assert.Equal(ErrorCode.PermissionDenied, await RefusedAs(h, clerk, request));
        }
        // Nor company administration, which needs Global.
        Assert.Equal(ErrorCode.PermissionDenied, await RefusedAs(h, clerk, new CreateBranch("QC", "Vietstar QC", "1 Lê Lợi")));
        Assert.Equal(ErrorCode.PermissionDenied, await RefusedAs(h, clerk, new CreateMenuItem(a.Coffee.CategoryId, "Trà", [new("M", 1_000)])));
        // B's order is unchanged.
        Assert.Empty((await h.SendAsync<OrderView>(new GetOrder(orderOfB.Id))).Lines);
    }

    [Fact]
    public async Task Roles_at_one_branch_add_up_and_a_role_at_two_branches_reaches_both()
    {
        // AC-US-POS-004-02, 004-03.
        await using var h = await OperationsHost.StartAsync(realPolicy: true);
        var a = await Demo.BuildAsync(h, code: "QA");
        var b = await Demo.BuildAsync(h, code: "QB");
        var c = await Demo.BuildAsync(h, code: "QC");
        var cashier = await RoleAsync(h, "Thu ngân", Cashier);
        var barista = await RoleAsync(h, "Pha chế", Barista);
        var clerk = await StaffAsync(h, "clerk.ab");
        await AssignAsync(h, clerk, cashier, AccessScope.Branch(a.Branch.Id));
        await AssignAsync(h, clerk, barista, AccessScope.Branch(a.Branch.Id));
        await AssignAsync(h, clerk, cashier, AccessScope.Branch(b.Branch.Id));

        await As<ShiftView>(h, clerk, new OpenShift(a.Branch.Id, 0));
        var order = await As<OrderView>(h, clerk, new CreateOrder(a.Branch.Id, null));
        order = await As<OrderView>(h, clerk, new AddOrderLine(order.Id, a.Medium.Id, 1, null));
        // Preparing at A comes from the barista role.
        await As<OrderView>(h, clerk, new StartLinePreparation(order.Lines[0].Id));
        await As<ShiftView>(h, clerk, new OpenShift(b.Branch.Id, 0));
        Assert.Equal(ErrorCode.PermissionDenied, await RefusedAs(h, clerk, new OpenShift(c.Branch.Id, 0)));
        Assert.Equal([a.Branch.Id, b.Branch.Id],
            (await As<IReadOnlyList<BranchView>>(h, clerk, new ListBranches())).Select(x => x.Id).Order());
    }

    [Fact]
    public async Task A_grant_needs_an_active_known_branch_and_an_operations_permission()
    {
        // AC-US-POS-004-04, 004-05; ADR 0014 point 9; OQ-07 (no delegation of identity administration at a branch).
        await using var h = await OperationsHost.StartAsync(realPolicy: true);
        var a = await Demo.BuildAsync(h, code: "QA");
        var closed = await h.SendAsync<BranchView>(new CreateBranch("QZ", "Vietstar QZ", "9 Lê Lợi"));
        await h.ExecuteAsync("UPDATE operations_branches SET status = 'inactive' WHERE id = $1", closed.Id);
        var clerk = await StaffAsync(h, "clerk.registry");
        var cashier = await RoleAsync(h, "Thu ngân", Cashier);

        AccessScope[] refused =
        [
            AccessScope.Branch(Guid.CreateVersion7()), AccessScope.Branch(closed.Id),
            AccessScope.Warehouse(a.Branch.Id), AccessScope.Resource("operations.branch", a.Branch.Id),
        ];
        foreach (var scope in refused)
        {
            Assert.Equal(ErrorCode.InvalidInput, await h.FailureAsync<AssignmentView>(new AssignRole(clerk.Id.Value, cashier.Id, scope, null)));
            Assert.Equal(ErrorCode.InvalidInput, await h.FailureAsync<GrantView>(new CreatePermissionGrant(clerk.Id.Value, P.OrdersRead, scope, null)));
        }
        // Identity and catalog permissions are Global only: a branch never receives administration.
        var admin = await RoleAsync(h, "Quản trị chi nhánh", P.OrdersRead, Permissions.RolesAssign.Code);
        Assert.Equal(ErrorCode.InvalidInput, await h.FailureAsync<AssignmentView>(new AssignRole(clerk.Id.Value, admin.Id, AccessScope.Branch(a.Branch.Id), null)));
        // So are the company-wide operations codes: a branch holder never appears to manage company data.
        foreach (var code in new[] { Permissions.RolesAssign.Code, Permissions.PermissionsGrant.Code, Permissions.UsersRead.Code, "catalog.products.read" }
            .Concat(OperationsPermissions.CompanyOnly))
        {
            Assert.Equal(ErrorCode.InvalidInput, await h.FailureAsync<GrantView>(new CreatePermissionGrant(clerk.Id.Value, code, AccessScope.Branch(a.Branch.Id), null)));
        }
        Assert.Equal(0, await h.CountAsync("SELECT count(*) FROM identity_role_assignments WHERE user_id = $1", clerk.Id.Value)
            + await h.CountAsync("SELECT count(*) FROM identity_permission_grants WHERE user_id = $1", clerk.Id.Value));

        // An active branch is accepted, as role and as direct grant.
        await AssignAsync(h, clerk, cashier, AccessScope.Branch(a.Branch.Id));
        await h.SendAsync<GrantView>(new CreatePermissionGrant(clerk.Id.Value, P.StockRead, AccessScope.Branch(a.Branch.Id), null));
    }

    [Fact]
    public async Task A_revoked_assignment_stops_the_next_request()
    {
        // AC-US-POS-004-07, 006-04.
        await using var h = await OperationsHost.StartAsync(realPolicy: true);
        var a = await Demo.BuildAsync(h, code: "QA");
        var clerk = await StaffAsync(h, "clerk.revoked");
        var assignment = await AssignAsync(h, clerk, await RoleAsync(h, "Thu ngân", Cashier), AccessScope.Branch(a.Branch.Id));
        await As<CurrentShift>(h, clerk, new GetCurrentShift(a.Branch.Id));

        await h.SendAsync<Unit>(new RemoveRoleAssignment(assignment.Id));
        Assert.Equal(ErrorCode.PermissionDenied, await RefusedAs(h, clerk, new GetCurrentShift(a.Branch.Id)));
        Assert.Equal(ErrorCode.PermissionDenied, await RefusedAs(h, clerk, new ListBranches()));
    }

    [Fact]
    public async Task Only_what_is_held_at_a_branch_can_be_passed_on_there()
    {
        // AC-US-POS-004-06; ADR 0014 point 7: delegation keeps the existing dominance rule per scope. A delegate holding
        // the cashier permissions only at A assigns the cashier role at A, never at B or globally; a branch employee
        // without the identity permission assigns nothing.
        await using var h = await OperationsHost.StartAsync(realPolicy: true);
        var a = await Demo.BuildAsync(h, code: "QA");
        var b = await Demo.BuildAsync(h, code: "QB");
        var cashier = await RoleAsync(h, "Thu ngân", Cashier);
        var delegate_ = await StaffAsync(h, "delegate");
        await h.SendAsync<GrantView>(new CreatePermissionGrant(delegate_.Id.Value, Permissions.RolesAssign.Code, AccessScope.Global, null));
        await AssignAsync(h, delegate_, cashier, AccessScope.Branch(a.Branch.Id));
        var clerk = await StaffAsync(h, "clerk.target");

        Assert.Equal(ErrorCode.PermissionDenied, await RefusedAs(h, delegate_, new AssignRole(clerk.Id.Value, cashier.Id, AccessScope.Branch(b.Branch.Id), null)));
        Assert.Equal(ErrorCode.PermissionDenied, await RefusedAs(h, delegate_, new AssignRole(clerk.Id.Value, cashier.Id, AccessScope.Global, null)));
        await As<AssignmentView>(h, delegate_, new AssignRole(clerk.Id.Value, cashier.Id, AccessScope.Branch(a.Branch.Id), null));

        // The clerk now holds the cashier role at A but no identity permission: it delegates nothing, even at A.
        var other = await StaffAsync(h, "clerk.other");
        Assert.Equal(ErrorCode.PermissionDenied, await RefusedAs(h, clerk, new AssignRole(other.Id.Value, cashier.Id, AccessScope.Branch(a.Branch.Id), null)));
        Assert.Equal(ErrorCode.PermissionDenied, await RefusedAs(h, clerk, new CreatePermissionGrant(other.Id.Value, P.OrdersRead, AccessScope.Branch(a.Branch.Id), null)));
    }

    [Fact]
    public async Task Company_master_data_is_read_from_an_active_branch_and_managed_globally()
    {
        // Implementation plan 06.2, section 3, point 2: receiving at A needs the ingredient list with a grant at A only.
        await using var h = await OperationsHost.StartAsync(realPolicy: true);
        var a = await Demo.BuildAsync(h, code: "QA");
        var keeper = await StaffAsync(h, "keeper.qa");
        var inventory = await RoleAsync(h, "Nhân viên kho", P.BranchesRead, P.IngredientsRead, P.StockRead, P.StockReceive);
        await AssignAsync(h, keeper, inventory, AccessScope.Branch(a.Branch.Id));

        var ingredients = (await As<Page<IngredientView>>(h, keeper, new ListIngredients())).Rows;
        Assert.Contains(ingredients, i => i.Id == a.Beans.Id);
        await As<StockMovementView>(h, keeper, new ReceiveStock(a.Branch.Id, a.Beans.Id, 1_000, EnteredUnit.Gram, 0, h.Clock.UtcNow, null, null));
        Assert.Equal(ErrorCode.PermissionDenied, await RefusedAs(h, keeper, new CreateIngredient("Đường", BaseUnit.Gram)));

        // Once A is deactivated the employee reads no company data, but still sees A's own history.
        await h.ExecuteAsync("UPDATE operations_branches SET status = 'inactive' WHERE id = $1", a.Branch.Id);
        Assert.Equal(ErrorCode.PermissionDenied, await RefusedAs(h, keeper, new ListIngredients()));
        Assert.Equal([a.Branch.Id], (await As<IReadOnlyList<BranchView>>(h, keeper, new ListBranches())).Select(x => x.Id));
        await As<IReadOnlyList<StockBalanceView>>(h, keeper, new ListStockBalances(a.Branch.Id));
        Assert.Equal(ErrorCode.FailedPrecondition,
            await RefusedAs(h, keeper, new ReceiveStock(a.Branch.Id, a.Beans.Id, 1_000, EnteredUnit.Gram, 0, h.Clock.UtcNow, null, null)));
    }

    [Fact]
    public async Task Global_grants_keep_their_meaning()
    {
        // AC-US-POS-069-03, 005-04: a Global holder reaches every branch and every branch's rows, including a new one.
        await using var h = await OperationsHost.StartAsync(realPolicy: true);
        var a = await Demo.BuildAsync(h, code: "QA");
        var manager = await StaffAsync(h, "manager.global");
        await AssignAsync(h, manager, await RoleAsync(h, "Thu ngân toàn hệ thống", Cashier), AccessScope.Global);
        var later = await h.SendAsync<BranchView>(new CreateBranch("QN", "Vietstar QN", "3 Lê Lợi"));

        Assert.Equal([a.Branch.Id, later.Id], (await As<IReadOnlyList<BranchView>>(h, manager, new ListBranches())).Select(x => x.Id).Order());
        await As<ShiftView>(h, manager, new OpenShift(later.Id, 0));
        await As<ShiftView>(h, manager, new OpenShift(a.Branch.Id, 0));
    }
}
