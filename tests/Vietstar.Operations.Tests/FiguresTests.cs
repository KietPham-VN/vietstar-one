using Vietstar.Application;
using Vietstar.Operations.Inventory;
using Vietstar.Operations.Inventory.Features;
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

public sealed class FiguresTests
{
    private static readonly DateOnly Today = new(2026, 12, 20);

    [Fact]
    public async Task The_demonstration_of_the_slice()
    {
        // Roadmap section 9.2, steps 1 to 7.
        await using var h = await OperationsHost.StartAsync();
        var demo = await Demo.BuildAsync(h);
        var at = h.Clock.UtcNow.AddMinutes(-5);
        await h.SendAsync<StockMovementView>(new ReceiveStock(demo.Branch.Id, demo.Beans.Id, 5_000, EnteredUnit.Kilogram, 250_000_000_000, at, null, null));
        await h.SendAsync<StockMovementView>(new ReceiveStock(demo.Branch.Id, demo.Milk.Id, 2_000_000, EnteredUnit.Millilitre, 90_000_000, at, null, null));
        await h.SendAsync<StockMovementView>(new ReceiveStock(demo.Branch.Id, demo.Ice.Id, 10_000, EnteredUnit.Kilogram, 2_000_000_000, at, null, null));
        await h.SendAsync<StockMovementView>(new ReceiveStock(demo.Branch.Id, demo.Cup.Id, 100_000, EnteredUnit.Piece, 500_000_000, at, null, null));
        Assert.Equal(new long[] { 5_000_000L, 2_000_000L, 10_000_000L, 100_000L }, await BalancesAsync(h, demo));

        await h.SendAsync<ShiftView>(new OpenShift(demo.Branch.Id, 500_000));
        var order = await h.SendAsync<OrderView>(new CreateOrder(demo.Branch.Id, null));
        order = await h.SendAsync<OrderView>(new AddOrderLine(order.Id, demo.Medium.Id, 2, null));
        Assert.Equal(58_000, order.Total);
        var payment = await h.SendAsync<PaymentView>(new CollectCashPayment(order.Id, 100_000));
        Assert.Equal(42_000, payment.Change);

        var paid = await h.SendAsync<DailyFigures>(new GetDailyFigures(demo.Branch.Id, Today));
        Assert.Equal((1, 58_000L), (paid.OrdersBooked, paid.BookedValue));
        Assert.Equal((58_000L, 58_000L, 0L, 0L), (paid.CashCollections, paid.PrepaymentsNotServed, paid.GrossSales, paid.UnpaidServedSales));
        Assert.Equal(558_000L, paid.ExpectedDrawerCash);
        Assert.Equal(payment.Id, Assert.Single(paid.Collections).PaymentId);
        Assert.Equal(order.Id, Assert.Single(paid.Bookings).OrderId);

        var line = order.Lines[0].Id;
        await h.SendAsync<OrderView>(new StartLinePreparation(line, "prep"));
        Assert.Equal(new long[] { 4_964_000L, 1_940_000L, 9_700_000L, 98_000L }, await BalancesAsync(h, demo));
        await h.SendAsync<OrderView>(new StartLinePreparation(line, "prep"));
        Assert.Equal(new long[] { 4_964_000L, 1_940_000L, 9_700_000L, 98_000L }, await BalancesAsync(h, demo));

        await h.SendAsync<OrderView>(new MarkLinePrepared(line));
        await h.SendAsync<OrderView>(new MarkLineServed(line));
        var served = await h.SendAsync<DailyFigures>(new GetDailyFigures(demo.Branch.Id, Today));
        Assert.Equal((58_000L, 0L), (served.GrossSales, served.PrepaymentsNotServed));
        Assert.Equal(line, Assert.Single(served.ServedLines).LineId);
        Assert.Empty(served.PrepaidOpenLines);
        AssertTotalsOpenToTheirTransactions(served);
    }

    [Fact]
    public async Task A_line_served_before_payment_is_an_unpaid_served_sale()
    {
        // Spec section 9.3, "Served, unpaid".
        await using var h = await OperationsHost.StartAsync();
        var demo = await Demo.BuildAsync(h, stocked: true);
        await h.SendAsync<ShiftView>(new OpenShift(demo.Branch.Id, 100_000));
        var order = await h.SendAsync<OrderView>(new CreateOrder(demo.Branch.Id, null));
        order = await h.SendAsync<OrderView>(new AddOrderLine(order.Id, demo.Large.Id, 1, null));
        await h.SendAsync<OrderView>(new StartLinePreparation(order.Lines[0].Id));
        await h.SendAsync<OrderView>(new MarkLinePrepared(order.Lines[0].Id));
        await h.SendAsync<OrderView>(new MarkLineServed(order.Lines[0].Id));

        var figures = await h.SendAsync<DailyFigures>(new GetDailyFigures(demo.Branch.Id, Today));
        Assert.Equal((35_000L, 35_000L, 0L, 0L), (figures.GrossSales, figures.UnpaidServedSales, figures.CashCollections, figures.PrepaymentsNotServed));
        Assert.Equal(100_000L, figures.ExpectedDrawerCash);
        AssertTotalsOpenToTheirTransactions(figures);

        await h.SendAsync<PaymentView>(new CollectCashPayment(order.Id, null));
        figures = await h.SendAsync<DailyFigures>(new GetDailyFigures(demo.Branch.Id, Today));
        Assert.Equal((35_000L, 0L, 35_000L), (figures.GrossSales, figures.UnpaidServedSales, figures.CashCollections));
    }

    [Fact]
    public async Task Each_figure_is_dated_by_its_own_event()
    {
        // Spec section 9.1: a booking on 20/12 served after midnight is a sale on 21/12, not 20/12.
        await using var h = await OperationsHost.StartAsync();
        var demo = await Demo.BuildAsync(h, stocked: true);
        h.Clock.Set(new DateTimeOffset(2026, 12, 20, 16, 50, 0, TimeSpan.Zero));
        await h.SendAsync<ShiftView>(new OpenShift(demo.Branch.Id, 0));
        var order = await h.SendAsync<OrderView>(new CreateOrder(demo.Branch.Id, null));
        order = await h.SendAsync<OrderView>(new AddOrderLine(order.Id, demo.Medium.Id, 1, null));
        await h.SendAsync<PaymentView>(new CollectCashPayment(order.Id, null));
        await h.SendAsync<OrderView>(new StartLinePreparation(order.Lines[0].Id));
        await h.SendAsync<OrderView>(new MarkLinePrepared(order.Lines[0].Id));
        h.Clock.Set(new DateTimeOffset(2026, 12, 20, 17, 10, 0, TimeSpan.Zero));
        await h.SendAsync<OrderView>(new MarkLineServed(order.Lines[0].Id));

        var day1 = await h.SendAsync<DailyFigures>(new GetDailyFigures(demo.Branch.Id, Today));
        var day2 = await h.SendAsync<DailyFigures>(new GetDailyFigures(demo.Branch.Id, Today.AddDays(1)));
        Assert.Equal((1, 29_000L, 29_000L, 0L), (day1.OrdersBooked, day1.BookedValue, day1.CashCollections, day1.GrossSales));
        Assert.Equal((0, 0L, 0L, 29_000L), (day2.OrdersBooked, day2.BookedValue, day2.CashCollections, day2.GrossSales));
    }

    [Fact]
    public async Task Figures_are_read_only_at_branches_the_caller_holds()
    {
        await using var h = await OperationsHost.StartAsync();
        var a = await Demo.BuildAsync(h, code: "QA");
        var b = await Demo.BuildAsync(h, code: "QB");
        var manager = await h.StaffAsync("manager.a", AccessScope.Branch(a.Branch.Id), OperationsPermissions.ReportsSales);
        var cashier = await h.StaffAsync("cashier.a", AccessScope.Branch(a.Branch.Id), OperationsPermissions.OrdersRead, OperationsPermissions.StockRead);

        await h.SendAsync<DailyFigures>(new GetDailyFigures(a.Branch.Id, Today), manager);
        Assert.Equal(ErrorCode.PermissionDenied, await h.FailureAsync<DailyFigures>(new GetDailyFigures(b.Branch.Id, Today), manager));
        Assert.Equal(ErrorCode.PermissionDenied, await h.FailureAsync<DailyFigures>(new GetDailyFigures(a.Branch.Id, Today), cashier));
        Assert.Equal(ErrorCode.NotFound, await h.FailureAsync<DailyFigures>(new GetDailyFigures(Guid.NewGuid(), Today)));
    }

    private static void AssertTotalsOpenToTheirTransactions(DailyFigures f)
    {
        // AC-US-POS-066-01 for the totals of the slice.
        Assert.Equal(f.OrdersBooked, f.Bookings.Count);
        Assert.Equal(f.BookedValue, f.Bookings.Sum(o => o.Total));
        Assert.Equal(f.GrossSales, f.ServedLines.Sum(l => l.Amount));
        Assert.Equal(f.CashCollections, f.Collections.Sum(p => p.Amount));
        Assert.Equal(f.PrepaymentsNotServed, f.PrepaidOpenLines.Sum(l => l.Amount));
        Assert.Equal(f.UnpaidServedSales, f.UnpaidServedLines.Sum(l => l.Amount));
        Assert.Equal(f.ExpectedDrawerCash, f.DrawerEntries.Count == 0 ? null : f.DrawerEntries.Sum(e => e.Amount));
        Assert.DoesNotContain(f.GetType().GetProperties(), p => p.Name.Contains("Cost", StringComparison.Ordinal) || p.Name.Contains("Profit", StringComparison.Ordinal));
    }

    private static async Task<long[]> BalancesAsync(OperationsHost h, Demo demo)
    {
        var balances = await h.SendAsync<IReadOnlyList<StockBalanceView>>(new ListStockBalances(demo.Branch.Id));
        return [.. new[] { demo.Beans, demo.Milk, demo.Ice, demo.Cup }.Select(i => balances.Single(b => b.IngredientId == i.Id).QuantityMilli)];
    }
}
