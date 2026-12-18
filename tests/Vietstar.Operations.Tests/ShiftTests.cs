using Vietstar.Application;
using Vietstar.Operations.Shifts;
using Vietstar.Operations.Shifts.Features;
using Vietstar.Operations.Tests.Support;
using Vietstar.SharedKernel;

namespace Vietstar.Operations.Tests;

public sealed class ShiftTests
{
    [Fact]
    public async Task Opening_a_shift_records_the_counted_cash_and_the_opener()
    {
        // AC-US-POS-050-01.
        await using var h = await OperationsHost.StartAsync();
        var demo = await Demo.BuildAsync(h);
        var shift = await h.SendAsync<ShiftView>(new OpenShift(demo.Branch.Id, 500_000));

        Assert.Equal(500_000, shift.OpeningCash);
        Assert.Equal(500_000, shift.ExpectedCash);
        Assert.Equal([h.AdminId.Value], shift.Participants);
        Assert.Equal(h.Clock.UtcNow, shift.OpenedAt);
        Assert.Equal(BusinessDate.Of(h.Clock.UtcNow), shift.BusinessDate);
        Assert.Equal(1, await h.CountAsync("SELECT count(*) FROM operations_cash_entries WHERE shift_id = $1 AND entry_type = 'opening' AND amount = 500000", shift.Id));
        Assert.Equal(1, await h.CountAsync("SELECT count(*) FROM audit_records WHERE action = 'operations.shift.opened' AND resource_id = $1", shift.Id));
        Assert.Equal(shift, (await h.SendAsync<CurrentShift>(new GetCurrentShift(demo.Branch.Id))).Shift);
    }

    [Fact]
    public async Task A_second_open_shift_at_the_branch_is_a_conflict()
    {
        // AC-US-POS-050-02.
        await using var h = await OperationsHost.StartAsync();
        var demo = await Demo.BuildAsync(h);
        await h.SendAsync<ShiftView>(new OpenShift(demo.Branch.Id, 500_000));
        Assert.Equal(ErrorCode.Conflict, await h.FailureAsync<ShiftView>(new OpenShift(demo.Branch.Id, 100_000)));
    }

    [Fact]
    public async Task Two_simultaneous_openings_leave_exactly_one_shift()
    {
        // AC-US-POS-050-03.
        await using var h = await OperationsHost.StartAsync();
        var demo = await Demo.BuildAsync(h);
        var other = await h.StaffAsync("cashier.two", AccessScope.Branch(demo.Branch.Id), OperationsPermissions.ShiftsOpen);
        var results = await Task.WhenAll(
            Outcome(() => h.SendAsync<ShiftView>(new OpenShift(demo.Branch.Id, 500_000))),
            Outcome(() => h.SendAsync<ShiftView>(new OpenShift(demo.Branch.Id, 300_000), other)));

        Assert.Single(results, r => r is null);
        Assert.Single(results, r => r == ErrorCode.Conflict);
        Assert.Equal(1, await h.CountAsync("SELECT count(*) FROM operations_shifts WHERE branch_id = $1", demo.Branch.Id));
    }

    [Fact]
    public async Task Negative_opening_cash_is_refused()
    {
        // AC-US-POS-050-05.
        await using var h = await OperationsHost.StartAsync();
        var demo = await Demo.BuildAsync(h);
        Assert.Equal(ErrorCode.InvalidInput, await h.FailureAsync<ShiftView>(new OpenShift(demo.Branch.Id, -1)));
        Assert.Null((await h.SendAsync<CurrentShift>(new GetCurrentShift(demo.Branch.Id))).Shift);
    }

    [Fact]
    public async Task Shifts_are_opened_and_read_only_at_branches_the_caller_holds()
    {
        await using var h = await OperationsHost.StartAsync();
        var a = await Demo.BuildAsync(h, code: "QA");
        var b = await Demo.BuildAsync(h, code: "QB");
        var cashier = await h.StaffAsync("cashier.a", AccessScope.Branch(a.Branch.Id), OperationsPermissions.ShiftsOpen, OperationsPermissions.ShiftsRead);
        await h.SendAsync<ShiftView>(new OpenShift(a.Branch.Id, 0), cashier);
        Assert.Equal(ErrorCode.PermissionDenied, await h.FailureAsync<ShiftView>(new OpenShift(b.Branch.Id, 0), cashier));
        Assert.Equal(ErrorCode.PermissionDenied, await h.FailureAsync<CurrentShift>(new GetCurrentShift(b.Branch.Id), cashier));
        Assert.Equal(ErrorCode.NotFound, await h.FailureAsync<ShiftView>(new OpenShift(Guid.NewGuid(), 0)));
    }

    internal static async Task<ErrorCode?> Outcome(Func<Task> action)
    {
        try
        {
            await action();
            return null;
        }
        catch (VietstarException error)
        {
            return error.Code;
        }
    }
}
