using Vietstar.Application;
using Vietstar.Operations.Branches;
using Vietstar.Operations.Branches.Features;
using Vietstar.Operations.Tests.Support;
using Vietstar.SharedKernel;

namespace Vietstar.Operations.Tests;

/// <summary>Tables of a branch (US-POS-038, BR-POS-091, 095).</summary>
public sealed class TableTests
{
    [Fact]
    public async Task A_table_belongs_to_its_branch_with_a_code_unique_there()
    {
        // AC-US-POS-038-01, 038-02.
        await using var h = await OperationsHost.StartAsync();
        var a = await h.SendAsync<BranchView>(new CreateBranch("QA", "Vietstar QA", "1 Lê Lợi"));
        var b = await h.SendAsync<BranchView>(new CreateBranch("QB", "Vietstar QB", "2 Lê Lợi"));

        var table = await h.SendAsync<TableView>(new CreateTable(a.Id, "B4"));
        Assert.Equal((a.Id, "B4", true), (table.BranchId, table.Code, table.Active));
        Assert.Equal(ErrorCode.Conflict, await h.FailureAsync<TableView>(new CreateTable(a.Id, "B4")));
        await h.SendAsync<TableView>(new CreateTable(b.Id, "B4"));

        Assert.Equal(["B4"], (await h.SendAsync<IReadOnlyList<TableView>>(new ListTables(a.Id))).Select(t => t.Code));
        Assert.Equal(1, await h.CountAsync("SELECT count(*) FROM audit_records WHERE action = 'operations.table.created' AND branch_id = $1", a.Id));
    }

    [Fact]
    public async Task A_table_is_renamed_deactivated_and_reactivated_never_deleted()
    {
        // AC-US-POS-038-03 and 038-04 are completed with dine-in orders in 06.5 (implementation plan 06.3, section 12).
        await using var h = await OperationsHost.StartAsync();
        var a = await h.SendAsync<BranchView>(new CreateBranch("QA", "Vietstar QA", "1 Lê Lợi"));
        var table = await h.SendAsync<TableView>(new CreateTable(a.Id, "B4"));
        await h.SendAsync<TableView>(new CreateTable(a.Id, "B5"));

        var renamed = await h.SendAsync<TableView>(new UpdateTable(table.Id, "B6", table.Version));
        Assert.Equal("B6", renamed.Code);
        Assert.Equal(ErrorCode.Conflict, await h.FailureAsync<TableView>(new UpdateTable(table.Id, "B5", renamed.Version)));
        Assert.Equal(ErrorCode.ConcurrencyConflict, await h.FailureAsync<TableView>(new UpdateTable(table.Id, "B7", table.Version)));

        var inactive = await h.SendAsync<TableView>(new SetTableActive(table.Id, false, renamed.Version));
        Assert.False(inactive.Active);
        Assert.Equal([("B5", true), ("B6", false)], (await h.SendAsync<IReadOnlyList<TableView>>(new ListTables(a.Id))).Select(t => (t.Code, t.Active)));
        Assert.True((await h.SendAsync<TableView>(new SetTableActive(table.Id, true, inactive.Version))).Active);
        Assert.Equal(ErrorCode.NotFound, await h.FailureAsync<TableView>(new SetTableActive(Guid.NewGuid(), true, 1)));
    }

    [Fact]
    public async Task Codes_are_validated_and_a_deactivated_branch_takes_no_new_table()
    {
        await using var h = await OperationsHost.StartAsync();
        var a = await h.SendAsync<BranchView>(new CreateBranch("QA", "Vietstar QA", "1 Lê Lợi"));
        Assert.Equal(ErrorCode.InvalidInput, await h.FailureAsync<TableView>(new CreateTable(a.Id, "")));
        Assert.Equal(ErrorCode.InvalidInput, await h.FailureAsync<TableView>(new CreateTable(a.Id, "B12345678901")));
        await h.SendAsync<BranchView>(new DeactivateBranch(a.Id, a.Version));
        Assert.Equal(ErrorCode.FailedPrecondition, await h.FailureAsync<TableView>(new CreateTable(a.Id, "B1")));
    }

    [Fact]
    public async Task Tables_are_managed_at_their_own_branch_only()
    {
        await using var h = await OperationsHost.StartAsync();
        var a = await h.SendAsync<BranchView>(new CreateBranch("QA", "Vietstar QA", "1 Lê Lợi"));
        var b = await h.SendAsync<BranchView>(new CreateBranch("QB", "Vietstar QB", "2 Lê Lợi"));
        var atB = await h.SendAsync<TableView>(new CreateTable(b.Id, "B1"));
        var managerA = await h.StaffAsync("manager.a", AccessScope.Branch(a.Id), OperationsPermissions.TablesManage, OperationsPermissions.BranchesRead);

        await h.SendAsync<TableView>(new CreateTable(a.Id, "A1"), managerA);
        Assert.Equal(ErrorCode.PermissionDenied, await h.FailureAsync<TableView>(new CreateTable(b.Id, "B2"), managerA));
        Assert.Equal(ErrorCode.PermissionDenied, await h.FailureAsync<TableView>(new SetTableActive(atB.Id, false, atB.Version), managerA));
        Assert.Equal(ErrorCode.PermissionDenied, await h.FailureAsync<IReadOnlyList<TableView>>(new ListTables(b.Id), managerA));
    }
}
