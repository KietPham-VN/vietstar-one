using System.Text.Json;
using Vietstar.Application;
using Vietstar.Operations.Branches;
using Vietstar.Operations.Branches.Features;
using Vietstar.Operations.Inventory;
using Vietstar.Operations.Inventory.Features;
using Vietstar.Operations.Menu;
using Vietstar.Operations.Menu.Features;
using Vietstar.Operations.Payments;
using Vietstar.Operations.Payments.Features;
using Vietstar.Operations.Reporting;
using Vietstar.Operations.Reporting.Features;
using Vietstar.Operations.Sales;
using Vietstar.Operations.Sales.Features;
using Vietstar.Operations.Shifts;
using Vietstar.Operations.Shifts.Features;
using Vietstar.Operations.Tests.Support;
using Vietstar.SharedKernel;

namespace Vietstar.Operations.Tests;

/// <summary>Editing, deactivating and reactivating a branch (US-POS-001, 003; BR-POS-009, 010; ADR 0014 point 9).</summary>
public sealed class BranchLifecycleTests
{
    private static async Task<JsonElement> DetailAsync(OperationsHost h, string action, Guid branch)
    {
        var json = await h.ScalarAsync<string>(
            "SELECT detail::text FROM audit_records WHERE action = $1 AND resource_id = $2 AND branch_id = $2 ORDER BY occurred_at DESC, id DESC LIMIT 1",
            action, branch);
        return JsonElement.Parse(json);
    }

    [Fact]
    public async Task An_edit_stores_the_name_and_address_and_audits_them_before_and_after()
    {
        // AC-US-POS-001-02, BR-POS-010.
        await using var h = await OperationsHost.StartAsync();
        var branch = await h.SendAsync<BranchView>(new CreateBranch("Q1", "Vietstar Quận 1", "12 Lê Lợi"));
        var created = await DetailAsync(h, "operations.branch.created", branch.Id);
        Assert.Equal(("Q1", "Vietstar Quận 1"), (created.GetProperty("code").GetString(), created.GetProperty("name").GetString()));

        var edited = await h.SendAsync<BranchView>(new UpdateBranch(branch.Id, "  Vietstar Bến Thành ", "12 Lê Lợi", branch.Version));
        Assert.Equal(("Q1", "Vietstar Bến Thành", "12 Lê Lợi", branch.Version + 1), (edited.Code, edited.Name, edited.Address, edited.Version));
        Assert.Equal(edited, Assert.Single(await h.SendAsync<IReadOnlyList<BranchView>>(new ListBranches())));
        var detail = await DetailAsync(h, "operations.branch.updated", branch.Id);
        Assert.Equal("Vietstar Quận 1", detail.GetProperty("name").GetProperty("before").GetString());
        Assert.Equal("Vietstar Bến Thành", detail.GetProperty("name").GetProperty("after").GetString());
        // An unchanged value is not recorded.
        Assert.False(detail.TryGetProperty("address", out _));
    }

    [Fact]
    public async Task An_edit_from_an_old_version_is_a_concurrency_conflict()
    {
        // AC-US-POS-001-06.
        await using var h = await OperationsHost.StartAsync();
        var branch = await h.SendAsync<BranchView>(new CreateBranch("Q1", "Vietstar Quận 1", "12 Lê Lợi"));
        await h.SendAsync<BranchView>(new UpdateBranch(branch.Id, "Tên một", "12 Lê Lợi", branch.Version));

        Assert.Equal(ErrorCode.ConcurrencyConflict, await h.FailureAsync<BranchView>(new UpdateBranch(branch.Id, "Tên hai", "12 Lê Lợi", branch.Version)));
        Assert.Equal(ErrorCode.NotFound, await h.FailureAsync<BranchView>(new UpdateBranch(Guid.CreateVersion7(), "Tên", "Địa chỉ", 1)));
        Assert.Equal(ErrorCode.InvalidInput, await h.FailureAsync<BranchView>(new UpdateBranch(branch.Id, " ", "12 Lê Lợi", branch.Version + 1)));
        Assert.Equal("Tên một", Assert.Single(await h.SendAsync<IReadOnlyList<BranchView>>(new ListBranches())).Name);
    }

    [Fact]
    public async Task Deactivation_waits_for_the_open_shift_and_unfinished_orders()
    {
        // AC-US-POS-003-02, 003-03.
        await using var h = await OperationsHost.StartAsync();
        var demo = await Demo.BuildAsync(h, stocked: true);
        var branch = demo.Branch;
        await h.SendAsync<ShiftView>(new OpenShift(branch.Id, 0));
        var order = await h.SendAsync<OrderView>(new CreateOrder(branch.Id, null));
        order = await h.SendAsync<OrderView>(new AddOrderLine(order.Id, demo.Medium.Id, 1, null));
        // An order without lines keeps nothing open.
        await h.SendAsync<OrderView>(new CreateOrder(branch.Id, null));

        Assert.Equal(new BranchActivity(true, 1), await h.SendAsync<BranchActivity>(new GetBranchActivity(branch.Id)));
        var refused = await Assert.ThrowsAsync<VietstarException>(() => h.SendAsync<BranchView>(new DeactivateBranch(branch.Id, branch.Version)));
        Assert.Equal((ErrorCode.FailedPrecondition, "the branch has an open shift"), (refused.Code, refused.Message));

        // The order is paid and served; the shift stays open, so deactivation still waits (no shift closing until 06.6a).
        await h.SendAsync<PaymentView>(new CollectCashPayment(order.Id, null));
        await h.SendAsync<OrderView>(new StartLinePreparation(order.Lines[0].Id));
        Assert.Equal(new BranchActivity(true, 1), await h.SendAsync<BranchActivity>(new GetBranchActivity(branch.Id)));
        await h.SendAsync<OrderView>(new MarkLinePrepared(order.Lines[0].Id));
        await h.SendAsync<OrderView>(new MarkLineServed(order.Lines[0].Id));
        Assert.Equal(new BranchActivity(true, 0), await h.SendAsync<BranchActivity>(new GetBranchActivity(branch.Id)));
        Assert.True((await h.SendAsync<IReadOnlyList<BranchView>>(new ListBranches()))[0].Active);
        Assert.Equal(0, await h.CountAsync("SELECT count(*) FROM audit_records WHERE action = 'operations.branch.deactivated'"));
    }

    [Fact]
    public async Task A_deactivated_branch_accepts_no_new_work_keeps_its_history_and_can_be_reactivated()
    {
        // AC-US-POS-003-01, 003-04; ADR 0014 point 9.
        await using var h = await OperationsHost.StartAsync();
        var demo = await Demo.BuildAsync(h, stocked: true);
        var branch = demo.Branch;
        var inactive = await h.SendAsync<BranchView>(new DeactivateBranch(branch.Id, branch.Version));
        Assert.False(inactive.Active);
        Assert.Equal(ErrorCode.FailedPrecondition, await h.FailureAsync<BranchView>(new DeactivateBranch(branch.Id, inactive.Version)));

        // No new shift, order, line, receipt or listing.
        Assert.Equal(ErrorCode.FailedPrecondition, await h.FailureAsync<ShiftView>(new OpenShift(branch.Id, 0)));
        Assert.Equal(ErrorCode.FailedPrecondition, await h.FailureAsync<OrderView>(new CreateOrder(branch.Id, null)));
        Assert.Equal(ErrorCode.FailedPrecondition, await h.FailureAsync<StockMovementView>(
            new ReceiveStock(branch.Id, demo.Beans.Id, 1_000, EnteredUnit.Gram, 0, h.Clock.UtcNow, null, null)));
        Assert.Equal(ErrorCode.FailedPrecondition, await h.FailureAsync<BranchMenuView>(new ListBranchMenuItem(branch.Id, demo.Coffee.Id)));
        // Its data stays readable.
        Assert.NotEmpty(await h.SendAsync<IReadOnlyList<StockBalanceView>>(new ListStockBalances(branch.Id)));
        Assert.NotEmpty((await h.SendAsync<BranchMenuView>(new GetBranchMenu(branch.Id))).Categories);
        await h.SendAsync<DailyFigures>(new GetDailyFigures(branch.Id, BusinessDate.Of(h.Clock.UtcNow)));

        var active = await h.SendAsync<BranchView>(new ReactivateBranch(branch.Id, inactive.Version));
        Assert.True(active.Active);
        await h.SendAsync<ShiftView>(new OpenShift(branch.Id, 0));
        Assert.False((await DetailAsync(h, "operations.branch.deactivated", branch.Id)).GetProperty("active").GetProperty("after").GetBoolean());
        Assert.True((await DetailAsync(h, "operations.branch.reactivated", branch.Id)).GetProperty("active").GetProperty("after").GetBoolean());
    }

    [Fact]
    public async Task No_line_is_added_to_an_order_of_an_inactive_branch()
    {
        // An order without lines does not keep a branch open (plan 06.2, section 3, point 8), so the line command checks
        // the branch itself. The state is set directly: until shifts close (06.6a) a branch with an order has an open shift.
        await using var h = await OperationsHost.StartAsync();
        var demo = await Demo.BuildAsync(h);
        await h.SendAsync<ShiftView>(new OpenShift(demo.Branch.Id, 0));
        var empty = await h.SendAsync<OrderView>(new CreateOrder(demo.Branch.Id, null));
        await h.ExecuteAsync("UPDATE operations_branches SET status = 'inactive' WHERE id = $1", demo.Branch.Id);

        Assert.Equal(ErrorCode.FailedPrecondition, await h.FailureAsync<OrderView>(new AddOrderLine(empty.Id, demo.Medium.Id, 1, null)));
        Assert.Empty((await h.SendAsync<OrderView>(new GetOrder(empty.Id))).Lines);
    }

    [Fact]
    public async Task Managing_a_branch_needs_the_permission_at_Global()
    {
        // AC-US-POS-001-05, extended to editing and the status.
        await using var h = await OperationsHost.StartAsync();
        var branch = await h.SendAsync<BranchView>(new CreateBranch("Q1", "Vietstar Quận 1", "12 Lê Lợi"));
        var local = await h.StaffAsync("branch.manager", AccessScope.Branch(branch.Id), OperationsPermissions.BranchesManage, OperationsPermissions.BranchesRead);

        Assert.Equal(ErrorCode.PermissionDenied, await h.FailureAsync<BranchView>(new UpdateBranch(branch.Id, "Tên", "Địa chỉ", branch.Version), local));
        Assert.Equal(ErrorCode.PermissionDenied, await h.FailureAsync<BranchView>(new DeactivateBranch(branch.Id, branch.Version), local));
        Assert.Equal(ErrorCode.PermissionDenied, await h.FailureAsync<BranchView>(new ReactivateBranch(branch.Id, branch.Version), local));
        Assert.Equal(ErrorCode.PermissionDenied, await h.FailureAsync<BranchActivity>(new GetBranchActivity(branch.Id), local));
        Assert.Equal(branch, Assert.Single(await h.SendAsync<IReadOnlyList<BranchView>>(new ListBranches(), local)));
    }
}
