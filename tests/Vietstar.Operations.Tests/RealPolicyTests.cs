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

/// <summary>
/// The module under the identity module's own policy (not <see cref="ScopedAccessControl"/>): the operations codes
/// are in the synchronized catalog, the administrator's Global grant covers every branch, and a principal without a
/// grant or without a live session is refused (ADR 0014). Branch grants under the same policy: <see cref="BranchAccessTests"/>.
/// </summary>
public sealed class RealPolicyTests
{
    [Fact]
    public async Task The_administrator_sells_at_a_branch_with_the_global_grant()
    {
        await using var h = await OperationsHost.StartAsync(realPolicy: true);
        var demo = await Demo.BuildAsync(h, stocked: true);
        await h.SendAsync<ShiftView>(new OpenShift(demo.Branch.Id, 200_000));
        var order = await h.SendAsync<OrderView>(new CreateOrder(demo.Branch.Id, null));
        order = await h.SendAsync<OrderView>(new AddOrderLine(order.Id, demo.Medium.Id, 1, null));
        await h.SendAsync<PaymentView>(new CollectCashPayment(order.Id, 50_000));
        await h.SendAsync<OrderView>(new StartLinePreparation(order.Lines[0].Id));

        var figures = await h.SendAsync<DailyFigures>(new GetDailyFigures(demo.Branch.Id, BusinessDate.Of(h.Clock.UtcNow)));
        Assert.Equal((29_000L, 229_000L), (figures.CashCollections, figures.ExpectedDrawerCash));
        Assert.Equal(OperationsPermissions.All.Count,
            await h.CountAsync("SELECT count(*) FROM identity_permissions WHERE code LIKE 'operations.%'"));
    }

    [Fact]
    public async Task Without_a_grant_or_a_session_nothing_is_allowed()
    {
        await using var h = await OperationsHost.StartAsync(realPolicy: true);
        var demo = await Demo.BuildAsync(h);
        var clerk = await h.UserAsync("no.grant");
        var session = await h.SessionAsync(clerk);
        var actor = Actor.Principal(clerk);

        Assert.Equal(ErrorCode.PermissionDenied, await h.FailureAsync<OrderView>(new CreateOrder(demo.Branch.Id, null), actor, session));
        Assert.Equal(ErrorCode.PermissionDenied, await h.FailureAsync<CurrentShift>(new GetCurrentShift(demo.Branch.Id), actor, session));
        Assert.Equal(ErrorCode.PermissionDenied, await h.FailureAsync<OrderView>(new GetOrder(Guid.NewGuid()), actor, session));
        // The administrator without a live session is not authenticated, whatever its grants.
        Assert.Equal(ErrorCode.Unauthenticated, await h.FailureAsync<CurrentShift>(new GetCurrentShift(demo.Branch.Id), h.Admin));
    }
}
