using Vietstar.Application;
using Vietstar.Operations.Payments;
using Vietstar.Operations.Payments.Features;
using Vietstar.Operations.Sales;
using Vietstar.Operations.Sales.Features;
using Vietstar.Operations.Shifts;
using Vietstar.Operations.Shifts.Features;
using Vietstar.Operations.Tests.Support;
using Vietstar.SharedKernel;
using static Vietstar.Operations.Tests.ShiftTests;

namespace Vietstar.Operations.Tests;

public sealed class CashPaymentTests
{
    private static async Task<(Demo Demo, ShiftView Shift, OrderView Order)> OrderOf58000Async(OperationsHost h)
    {
        var demo = await Demo.BuildAsync(h);
        var shift = await h.SendAsync<ShiftView>(new OpenShift(demo.Branch.Id, 500_000));
        var order = await h.SendAsync<OrderView>(new CreateOrder(demo.Branch.Id, null));
        order = await h.SendAsync<OrderView>(new AddOrderLine(order.Id, demo.Medium.Id, 2, null));
        return (demo, shift, order);
    }

    [Fact]
    public async Task Cash_is_taken_with_change_and_written_to_the_drawer()
    {
        // AC-US-POS-041-01, AC-US-POS-041-08.
        await using var h = await OperationsHost.StartAsync();
        var (demo, shift, order) = await OrderOf58000Async(h);

        var payment = await h.SendAsync<PaymentView>(new CollectCashPayment(order.Id, 100_000));
        Assert.Equal((58_000L, 100_000L, 42_000L), (payment.Amount, payment.Received, payment.Change));
        Assert.Equal((shift.Id, h.AdminId.Value), (payment.ShiftId, payment.CashierId));

        var paid = await h.SendAsync<OrderView>(new GetOrder(order.Id));
        Assert.Equal("paid", paid.PaymentStatus);
        Assert.Equal("created", paid.FulfillmentStatus);
        var current = (await h.SendAsync<CurrentShift>(new GetCurrentShift(demo.Branch.Id))).Shift!;
        Assert.Equal((58_000L, 558_000L), (current.CashSales, current.ExpectedCash));
        Assert.Equal(1, await h.CountAsync("SELECT count(*) FROM operations_cash_entries WHERE entry_type = 'cash_sale' AND amount = 58000 AND payment_id = $1", payment.Id));
        Assert.Equal(1, await h.CountAsync("SELECT count(*) FROM audit_records WHERE action = 'operations.payment.cash_collected' AND resource_id = $1", payment.Id));
    }

    [Fact]
    public async Task The_exact_amount_shortcut_gives_no_change()
    {
        // AC-US-POS-041-02.
        await using var h = await OperationsHost.StartAsync();
        var (_, _, order) = await OrderOf58000Async(h);
        var payment = await h.SendAsync<PaymentView>(new CollectCashPayment(order.Id, null));
        Assert.Equal((58_000L, 58_000L, 0L), (payment.Amount, payment.Received, payment.Change));
    }

    [Fact]
    public async Task Too_little_cash_and_empty_orders_are_refused()
    {
        // AC-US-POS-041-03.
        await using var h = await OperationsHost.StartAsync();
        var (demo, _, order) = await OrderOf58000Async(h);
        Assert.Equal(ErrorCode.InvalidInput, await h.FailureAsync<PaymentView>(new CollectCashPayment(order.Id, 57_999)));
        Assert.Equal(ErrorCode.InvalidInput, await h.FailureAsync<PaymentView>(new CollectCashPayment(order.Id, -1)));
        var empty = await h.SendAsync<OrderView>(new CreateOrder(demo.Branch.Id, null));
        Assert.Equal(ErrorCode.FailedPrecondition, await h.FailureAsync<PaymentView>(new CollectCashPayment(empty.Id, 0)));
        Assert.Equal(0, await h.CountAsync("SELECT count(*) FROM operations_payments"));
    }

    [Fact]
    public async Task A_repeated_confirmation_takes_the_money_once()
    {
        // AC-US-POS-041-04.
        await using var h = await OperationsHost.StartAsync();
        var (_, _, order) = await OrderOf58000Async(h);
        var first = await h.SendAsync<PaymentView>(new CollectCashPayment(order.Id, 100_000, "pay-1"));
        Assert.Equal(first, await h.SendAsync<PaymentView>(new CollectCashPayment(order.Id, 100_000, "pay-1")));
        Assert.Equal(ErrorCode.FailedPrecondition, await h.FailureAsync<PaymentView>(new CollectCashPayment(order.Id, 100_000, "pay-2")));
        Assert.Equal(1, await h.CountAsync("SELECT count(*) FROM operations_payments"));
        Assert.Equal(1, await h.CountAsync("SELECT count(*) FROM operations_cash_entries WHERE entry_type = 'cash_sale'"));
        // A paid order takes no new lines (BR-POS-079).
        Assert.Equal(ErrorCode.FailedPrecondition, await h.FailureAsync<OrderView>(new AddOrderLine(order.Id, order.Lines[0].VariantId, 1, null)));
    }

    [Fact]
    public async Task Two_simultaneous_confirmations_take_the_money_once()
    {
        // AC-US-POS-041-05: two devices of the shift confirm the same order at once.
        await using var h = await OperationsHost.StartAsync();
        var (_, _, order) = await OrderOf58000Async(h);
        var results = await Task.WhenAll(
            Outcome(() => h.SendAsync<PaymentView>(new CollectCashPayment(order.Id, 100_000, "device-1"))),
            Outcome(() => h.SendAsync<PaymentView>(new CollectCashPayment(order.Id, 60_000, "device-2"))));
        Assert.Single(results, r => r is null);
        Assert.Single(results, r => r is ErrorCode.FailedPrecondition or ErrorCode.ConcurrencyConflict);
        Assert.Equal(1, await h.CountAsync("SELECT count(*) FROM operations_payments"));
    }

    [Fact]
    public async Task Taking_payment_needs_the_permission_at_the_order_branch()
    {
        // AC-US-POS-041-07.
        await using var h = await OperationsHost.StartAsync();
        var (demo, _, order) = await OrderOf58000Async(h);
        var reader = await h.StaffAsync("reader", AccessScope.Branch(demo.Branch.Id), OperationsPermissions.OrdersRead);
        Assert.Equal(ErrorCode.PermissionDenied, await h.FailureAsync<PaymentView>(new CollectCashPayment(order.Id, null), reader));
        Assert.Equal(ErrorCode.PermissionDenied, await h.FailureAsync<PaymentView>(new CollectCashPayment(Guid.NewGuid(), null), reader));
        Assert.Equal(ErrorCode.NotFound, await h.FailureAsync<PaymentView>(new CollectCashPayment(Guid.NewGuid(), null)));
    }
}
