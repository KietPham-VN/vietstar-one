using Vietstar.Application;
using Vietstar.Operations.Payments;
using Vietstar.Operations.Payments.Features;
using Vietstar.Operations.Sales;
using Vietstar.Operations.Sales.Features;
using Vietstar.Operations.Shifts;
using Vietstar.Operations.Shifts.Features;
using Vietstar.Operations.Tests.Support;
using Vietstar.SharedKernel;

namespace Vietstar.Operations.Tests;

public sealed class OrderHistoryTests
{
    private static Task<Page<OrderView>> ListAsync(OperationsHost h, ListOrders query, Actor? actor = null) =>
        actor is null ? h.SendAsync<Page<OrderView>>(query) : h.SendAsync<Page<OrderView>>(query, actor);

    private static async Task<OrderView> OrderAsync(OperationsHost h, Demo demo)
    {
        var order = await h.SendAsync<OrderView>(new CreateOrder(demo.Branch.Id, null));
        return await h.SendAsync<OrderView>(new AddOrderLine(order.Id, demo.Medium.Id, 1, null));
    }

    [Fact]
    public async Task The_history_keeps_an_order_that_was_served_and_paid_or_served_and_not_paid()
    {
        // The active list drops an order once it is paid and served, and the preparation list drops a served line: the
        // history is where a drink handed over before payment is found again.
        await using var h = await OperationsHost.StartAsync();
        var demo = await Demo.BuildAsync(h, stocked: true);
        await h.SendAsync<ShiftView>(new OpenShift(demo.Branch.Id, 0));
        var done = await OrderAsync(h, demo);
        var owed = await OrderAsync(h, demo);
        var untouched = await OrderAsync(h, demo);
        foreach (var line in new[] { done.Lines[0].Id, owed.Lines[0].Id })
        {
            await h.SendAsync<OrderView>(new StartLinePreparation(line));
            await h.SendAsync<OrderView>(new MarkLinePrepared(line));
            await h.SendAsync<OrderView>(new MarkLineServed(line));
        }
        await h.SendAsync<PaymentView>(new CollectCashPayment(done.Id, null));

        var history = (await ListAsync(h, new ListOrders(demo.Branch.Id))).Rows;
        Assert.Equal([untouched.Id, owed.Id, done.Id], history.Select(o => o.Id));
        Assert.Equal([("unpaid", "created"), ("unpaid", "served"), ("paid", "served")], history.Select(o => (o.PaymentStatus, o.FulfillmentStatus)));
        Assert.Equal(await h.SendAsync<OrderView>(new GetOrder(owed.Id)), history[1]);
        Assert.Equal([untouched.Id, owed.Id], (await h.SendAsync<IReadOnlyList<OrderView>>(new ListActiveOrders(demo.Branch.Id))).Select(o => o.Id).Reverse());

        Assert.Equal([untouched.Id, owed.Id], (await ListAsync(h, new ListOrders(demo.Branch.Id, PaymentStatus: "unpaid"))).Rows.Select(o => o.Id));
        Assert.Equal([done.Id], (await ListAsync(h, new ListOrders(demo.Branch.Id, PaymentStatus: "paid"))).Rows.Select(o => o.Id));
        Assert.Equal(ErrorCode.InvalidInput, await h.FailureAsync<Page<OrderView>>(new ListOrders(demo.Branch.Id, PaymentStatus: "refunded")));
    }

    [Fact]
    public async Task The_history_pages_newest_first_and_filters_by_business_date()
    {
        // Around midnight in Ho Chi Minh City (17:00 UTC): two orders on the 20th, three on the 21st.
        await using var h = await OperationsHost.StartAsync();
        var demo = await Demo.BuildAsync(h);
        h.Clock.Set(new DateTimeOffset(2026, 12, 20, 16, 50, 0, TimeSpan.Zero));
        await h.SendAsync<ShiftView>(new OpenShift(demo.Branch.Id, 0));
        var orders = new List<OrderView>();
        for (var i = 0; i < 5; i++)
        {
            if (i == 2)
            {
                h.Clock.Set(new DateTimeOffset(2026, 12, 20, 17, 5, 0, TimeSpan.Zero));
            }
            orders.Add(await OrderAsync(h, demo));
        }
        var newestFirst = orders.Select(o => o.Id).Reverse().ToList();

        var first = await ListAsync(h, new ListOrders(demo.Branch.Id, PageSize: 2));
        var second = await ListAsync(h, new ListOrders(demo.Branch.Id, PageSize: 2, PageToken: first.NextPageToken!));
        var third = await ListAsync(h, new ListOrders(demo.Branch.Id, PageSize: 2, PageToken: second.NextPageToken!));
        Assert.Equal(newestFirst, first.Rows.Concat(second.Rows).Concat(third.Rows).Select(o => o.Id));
        Assert.Null(third.NextPageToken);
        // Exactly a page of rows has no next page.
        Assert.Null((await ListAsync(h, new ListOrders(demo.Branch.Id, PageSize: 5))).NextPageToken);

        var the20th = new DateOnly(2026, 12, 20);
        Assert.Equal(newestFirst[3..], (await ListAsync(h, new ListOrders(demo.Branch.Id, the20th))).Rows.Select(o => o.Id));
        Assert.Equal(newestFirst[..3], (await ListAsync(h, new ListOrders(demo.Branch.Id, the20th.AddDays(1)))).Rows.Select(o => o.Id));
        Assert.Empty((await ListAsync(h, new ListOrders(demo.Branch.Id, the20th.AddDays(2)))).Rows);

        // A token belongs to its list and filters; a size is 1 to 200.
        Assert.Equal(ErrorCode.InvalidInput, await h.FailureAsync<Page<OrderView>>(new ListOrders(demo.Branch.Id, the20th, PageSize: 2, PageToken: first.NextPageToken!)));
        Assert.Equal(ErrorCode.InvalidInput, await h.FailureAsync<Page<OrderView>>(new ListOrders(demo.Branch.Id, PageToken: "not-a-token")));
        Assert.Equal(ErrorCode.InvalidInput, await h.FailureAsync<Page<OrderView>>(new ListOrders(demo.Branch.Id, PageSize: 201)));
        Assert.Equal(ErrorCode.InvalidInput, await h.FailureAsync<Page<OrderView>>(new ListOrders(demo.Branch.Id, PageSize: -1)));
    }

    [Fact]
    public async Task The_history_of_a_branch_is_read_only_with_the_permission_there()
    {
        // ADR 0014: the list names its branch; the orders of another branch are never in it.
        await using var h = await OperationsHost.StartAsync();
        var a = await Demo.BuildAsync(h, code: "QA");
        var b = await Demo.BuildAsync(h, code: "QB");
        await h.SendAsync<ShiftView>(new OpenShift(a.Branch.Id, 0));
        await h.SendAsync<ShiftView>(new OpenShift(b.Branch.Id, 0));
        var orderA = await OrderAsync(h, a);
        await OrderAsync(h, b);
        var staffA = await h.StaffAsync("staff.a", AccessScope.Branch(a.Branch.Id), OperationsPermissions.OrdersRead);
        var seller = await h.StaffAsync("seller.a", AccessScope.Branch(a.Branch.Id), OperationsPermissions.OrdersCreate);

        Assert.Equal([orderA.Id], (await ListAsync(h, new ListOrders(a.Branch.Id), staffA)).Rows.Select(o => o.Id));
        Assert.Equal(ErrorCode.PermissionDenied, await h.FailureAsync<Page<OrderView>>(new ListOrders(b.Branch.Id), staffA));
        Assert.Equal(ErrorCode.PermissionDenied, await h.FailureAsync<Page<OrderView>>(new ListOrders(a.Branch.Id), seller));
        Assert.Equal(ErrorCode.NotFound, await h.FailureAsync<Page<OrderView>>(new ListOrders(Guid.CreateVersion7())));
    }
}
