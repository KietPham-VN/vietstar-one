using Vietstar.Application;
using Vietstar.Operations.Branches;
using Vietstar.Operations.Branches.Features;
using Vietstar.Operations.Tests.Support;
using Vietstar.SharedKernel;

namespace Vietstar.Operations.Tests;

public sealed class BranchTests
{
    [Fact]
    public async Task A_new_branch_is_active_in_Ho_Chi_Minh_City_and_audited()
    {
        // AC-US-POS-001-01.
        await using var h = await OperationsHost.StartAsync();
        var branch = await h.SendAsync<BranchView>(new CreateBranch("Q1", "Vietstar Quận 1", "12 Lê Lợi, Quận 1"));

        Assert.Equal("Q1", branch.Code);
        Assert.True(branch.Active);
        Assert.Equal("Asia/Ho_Chi_Minh", branch.TimeZone);
        Assert.Equal(1, await h.CountAsync(
            "SELECT count(*) FROM audit_records WHERE action = 'operations.branch.created' AND resource_id = $1 AND actor_id = $2",
            branch.Id, h.AdminId.Value));
        var listed = await h.SendAsync<IReadOnlyList<BranchView>>(new ListBranches());
        Assert.Equal(branch, Assert.Single(listed));
    }

    [Fact]
    public async Task A_second_branch_with_the_same_code_is_a_conflict()
    {
        // AC-US-POS-001-03.
        await using var h = await OperationsHost.StartAsync();
        await h.SendAsync<BranchView>(new CreateBranch("Q1", "Vietstar Quận 1", "12 Lê Lợi"));
        Assert.Equal(ErrorCode.Conflict, await h.FailureAsync<BranchView>(new CreateBranch("Q1", "Khác", "1 Hai Bà Trưng")));
        Assert.Equal(0, await h.CountAsync("SELECT count(*) FROM audit_records WHERE action = 'operations.branch.created' AND resource_id NOT IN (SELECT id FROM operations_branches)"));
    }

    [Fact]
    public async Task A_repeated_request_with_the_same_key_creates_one_branch()
    {
        await using var h = await OperationsHost.StartAsync();
        var first = await h.SendAsync<BranchView>(new CreateBranch("Q3", "Vietstar Quận 3", "5 Võ Văn Tần", "key-1"));
        var again = await h.SendAsync<BranchView>(new CreateBranch("Q3", "Vietstar Quận 3", "5 Võ Văn Tần", "key-1"));
        Assert.Equal(first, again);
        Assert.Equal(1, await h.CountAsync("SELECT count(*) FROM operations_branches"));
    }

    [Theory]
    [InlineData("q1", "Tên", "Địa chỉ")]
    [InlineData("Q", "Tên", "Địa chỉ")]
    [InlineData("Q12345678901", "Tên", "Địa chỉ")]
    [InlineData("Q-1", "Tên", "Địa chỉ")]
    [InlineData("Q1", " ", "Địa chỉ")]
    [InlineData("Q1", "Tên", "")]
    public async Task Invalid_branch_fields_are_refused(string code, string name, string address)
    {
        await using var h = await OperationsHost.StartAsync();
        Assert.Equal(ErrorCode.InvalidInput, await h.FailureAsync<BranchView>(new CreateBranch(code, name, address)));
    }

    [Fact]
    public async Task Creating_a_branch_needs_the_managing_permission_at_Global()
    {
        await using var h = await OperationsHost.StartAsync();
        var branch = await h.SendAsync<BranchView>(new CreateBranch("Q1", "Vietstar Quận 1", "12 Lê Lợi"));
        // A holder at one branch only cannot create branches: company master data is checked at Global (BR-POS-006).
        var local = await h.StaffAsync("branch.manager", AccessScope.Branch(branch.Id), OperationsPermissions.BranchesManage);
        var nobody = await h.StaffAsync("nobody");

        Assert.Equal(ErrorCode.PermissionDenied, await h.FailureAsync<BranchView>(new CreateBranch("Q2", "B", "C"), local));
        Assert.Equal(ErrorCode.PermissionDenied, await h.FailureAsync<BranchView>(new CreateBranch("Q2", "B", "C"), nobody));
        Assert.Equal(ErrorCode.Unauthenticated, await h.FailureAsync<BranchView>(new CreateBranch("Q2", "B", "C"), Actor.Anonymous));
        Assert.Equal(ErrorCode.PermissionDenied, await h.FailureAsync<IReadOnlyList<BranchView>>(new ListBranches(), nobody));
    }
}
