using System.Collections.Concurrent;
using System.Data;
using Microsoft.EntityFrameworkCore;
using Npgsql;
using Vietstar.Operations.Payments;
using Vietstar.Operations.Payments.Features;
using Vietstar.Operations.Persistence;
using Vietstar.Operations.Sales;
using Vietstar.Operations.Sales.Features;
using Vietstar.Operations.Sales.Persistence;
using Vietstar.Operations.Shifts;
using Vietstar.Operations.Shifts.Features;
using Vietstar.Operations.Tests.Support;

namespace Vietstar.Operations.Tests;

/// <summary>
/// The order board reads the active orders as a union of two conditions that partial indexes answer. These tests hold
/// it to the single predicate it replaced ("unpaid, or a line not yet served"), which stays here as the reference.
/// </summary>
public sealed class ActiveOrderBoardTests
{
    /// <summary>The board's own limit (<c>ListActiveOrdersHandler</c>).</summary>
    private const int Limit = 200;

    /// <summary>The board's predicate before it became a union: one condition with OR, in number order.</summary>
    private static IQueryable<OrderRow> Reference(OperationsDbContext db, Guid branch)
    {
        var lines = db.Set<OrderLineRow>();
        return db.Set<OrderRow>().AsNoTracking().Where(o => o.BranchId == branch
            && (o.PaymentStatus == PaymentStatuses.Unpaid || lines.Any(l => l.OrderId == o.Id && l.Status != LineStatuses.Served)));
    }

    /// <summary>Both forms read in one snapshot, so that orders changing meanwhile cannot tell them apart.</summary>
    private static async Task<(List<Guid> Board, List<Guid> Reference)> BothAsync(OperationsHost h, Guid branch)
    {
        await using var connection = new NpgsqlConnection(h.Database.ConnectionString);
        await connection.OpenAsync();
        await using var snapshot = await connection.BeginTransactionAsync(IsolationLevel.RepeatableRead);
        await using var db = new OperationsDbContext(new DbContextOptionsBuilder<OperationsDbContext>().UseNpgsql(connection).Options);
        await db.Database.UseTransactionAsync(snapshot);
        var board = await ListActiveOrdersHandler.Active(db, branch).OrderBy(o => o.Number).Take(Limit).Select(o => o.Id).ToListAsync();
        var reference = await Reference(db, branch).OrderBy(o => o.Number).Take(Limit).Select(o => o.Id).ToListAsync();
        return (board, reference);
    }

    private static async Task ExecuteAsync(OperationsHost h, string sql, params object[] parameters)
    {
        await using var connection = new NpgsqlConnection(h.Database.ConnectionString);
        await connection.OpenAsync();
        await using var command = new NpgsqlCommand(sql, connection);
        foreach (var parameter in parameters)
        {
            command.Parameters.AddWithValue(parameter);
        }
        await command.ExecuteNonQueryAsync();
    }

    /// <summary>
    /// Fills a branch with orders in every state, decided by the order's number alone: paid or not, and no line, lines
    /// all served, or lines in a mix of states. A share of the orders is active for both reasons at once.
    /// </summary>
    private static async Task FillAsync(OperationsHost h, Guid branch, Guid shift, Guid variant, int orders, int activeEvery)
    {
        await ExecuteAsync(h,
            """
            INSERT INTO operations_orders (id, branch_id, number, business_date, ticket, service_mode, payment_status, total,
                                           shift_id, created_by, created_at, updated_at, version)
            SELECT gen_random_uuid(), $1, g, DATE '2026-01-01' + g / 50, 1 + g % 50, 'takeaway',
                   CASE WHEN g % $5 = 0 OR g % ($5 * 3) = 1 THEN 'unpaid' ELSE 'paid' END, 29000, $2, $3, now(), now(), 1
            FROM generate_series(1, $4) g
            """, branch, shift, h.AdminId.Value, orders, activeEvery);
        // No line when the number divides by 11; otherwise one to three lines. A line is unserved when the order's
        // number and the line's position say so, which overlaps the unpaid orders and also falls on paid ones.
        await ExecuteAsync(h,
            """
            INSERT INTO operations_order_lines (id, order_id, branch_id, line_no, variant_id, item_name, variant_name, unit_price,
                                                quantity, amount, status, created_at, created_by, served_at, served_by,
                                                served_business_date, version)
            SELECT gen_random_uuid(), o.id, o.branch_id, n, $2, 'Cà phê sữa đá', 'M', 29000, 1, 29000, s.status, o.created_at, $3,
                   CASE WHEN s.status = 'served' THEN o.created_at END, CASE WHEN s.status = 'served' THEN $3 END,
                   CASE WHEN s.status = 'served' THEN o.business_date END, 1
            FROM operations_orders o
            CROSS JOIN LATERAL generate_series(1, 1 + (o.number % 3)::int) n
            CROSS JOIN LATERAL (SELECT CASE WHEN (o.number + n) % ($4 + 1) = 0 THEN (ARRAY['created', 'preparing', 'prepared'])[1 + (o.number % 3)::int]
                                            ELSE 'served' END AS status) s
            WHERE o.branch_id = $1 AND o.number % 11 <> 0
            """, branch, variant, h.AdminId.Value, activeEvery);
    }

    [Fact]
    public async Task The_board_lists_exactly_the_orders_the_single_predicate_lists()
    {
        await using var h = await OperationsHost.StartAsync();
        var busy = await Demo.BuildAsync(h, code: "Q1");
        var quiet = await Demo.BuildAsync(h, code: "Q2");
        var empty = await Demo.BuildAsync(h, code: "Q3");
        var busyShift = await h.SendAsync<ShiftView>(new OpenShift(busy.Branch.Id, 0));
        var quietShift = await h.SendAsync<ShiftView>(new OpenShift(quiet.Branch.Id, 0));
        // More active orders than the board shows at the first branch, a few among many finished ones at the second,
        // none at the third.
        await FillAsync(h, busy.Branch.Id, busyShift.Id, busy.Medium.Id, orders: 1500, activeEvery: 4);
        await FillAsync(h, quiet.Branch.Id, quietShift.Id, quiet.Medium.Id, orders: 2500, activeEvery: 97);
        await ExecuteAsync(h, "ANALYZE operations_orders, operations_order_lines");

        // The data holds what the comparison is about: orders active for each reason alone and for both.
        Assert.True(await h.CountAsync(
            """
            SELECT count(*) FROM operations_orders o WHERE o.payment_status = 'unpaid'
              AND EXISTS (SELECT 1 FROM operations_order_lines l WHERE l.order_id = o.id AND l.status <> 'served')
            """) > 0);
        Assert.True(await h.CountAsync(
            """
            SELECT count(*) FROM operations_orders o WHERE o.payment_status = 'paid'
              AND EXISTS (SELECT 1 FROM operations_order_lines l WHERE l.order_id = o.id AND l.status <> 'served')
            """) > 0);
        Assert.True(await h.CountAsync(
            """
            SELECT count(*) FROM operations_orders o WHERE o.payment_status = 'unpaid'
              AND NOT EXISTS (SELECT 1 FROM operations_order_lines l WHERE l.order_id = o.id)
            """) > 0);

        foreach (var (branch, expected) in new[] { (busy.Branch.Id, Limit), (quiet.Branch.Id, -1), (empty.Branch.Id, 0) })
        {
            var (board, reference) = await BothAsync(h, branch);
            Assert.Equal(reference, board);
            Assert.Equal(board.Count, board.Distinct().Count());
            if (expected >= 0)
            {
                Assert.Equal(expected, board.Count);
            }
            else
            {
                Assert.InRange(board.Count, 1, Limit - 1);
            }
            // The request itself, through the pipeline: the same orders in the same order, each with its lines.
            var views = await h.SendAsync<IReadOnlyList<OrderView>>(new ListActiveOrders(branch));
            Assert.Equal(reference, views.Select(o => o.Id));
            Assert.All(views, o => Assert.Equal(branch, o.BranchId));
            Assert.All(views, o => Assert.True(o.PaymentStatus == "unpaid" || o.Lines.Any(l => l.Status != "served")));
        }
    }

    /// <summary>
    /// One till: six orders of two lines. Each goes as far as the till's and the order's number say: fully done,
    /// served but unpaid, paid with one line still to serve, or untouched.
    /// </summary>
    private static async Task TillAsync(OperationsHost h, Demo demo, int till, ConcurrentBag<Guid> open, ConcurrentBag<Guid> finished)
    {
        for (var i = 0; i < 6; i++)
        {
            var order = await h.SendAsync<OrderView>(new CreateOrder(demo.Branch.Id, null));
            await h.SendAsync<OrderView>(new AddOrderLine(order.Id, demo.Medium.Id, 1, null));
            order = await h.SendAsync<OrderView>(new AddOrderLine(order.Id, demo.Large.Id, 1, null));
            var stop = (till + i) % 4;
            foreach (var line in order.Lines.Take(stop switch { 3 => 0, 2 => 1, _ => 2 }))
            {
                await h.SendAsync<OrderView>(new StartLinePreparation(line.Id));
                await h.SendAsync<OrderView>(new MarkLinePrepared(line.Id));
                await h.SendAsync<OrderView>(new MarkLineServed(line.Id));
            }
            if (stop is 0 or 2)
            {
                await h.SendAsync<PaymentView>(new CollectCashPayment(order.Id, null));
            }
            (stop == 0 ? finished : open).Add(order.Id);
        }
    }

    /// <summary>The board through the pipeline, read in one snapshot: no order twice, in number order, each active by what is shown with it.</summary>
    private static async Task AssertConsistentAsync(OperationsHost h, Guid branch)
    {
        var views = await h.SendAsync<IReadOnlyList<OrderView>>(new ListActiveOrders(branch));
        Assert.Equal(views.Count, views.Select(o => o.Id).Distinct().Count());
        Assert.Equal(views.OrderBy(o => o.Number).Select(o => o.Id), views.Select(o => o.Id));
        Assert.All(views, o => Assert.True(o.PaymentStatus == "unpaid" || o.Lines.Any(l => l.Status != "served")));
    }

    [Fact]
    public async Task The_board_matches_the_single_predicate_while_orders_are_created_prepared_served_and_paid()
    {
        await using var h = await OperationsHost.StartAsync();
        var demo = await Demo.BuildAsync(h, stocked: true);
        var branch = demo.Branch.Id;
        await h.SendAsync<ShiftView>(new OpenShift(branch, 0));
        var open = new ConcurrentBag<Guid>();
        var finished = new ConcurrentBag<Guid>();

        var tills = Task.WhenAll(Enumerable.Range(0, 4).Select(till => Task.Run(() => TillAsync(h, demo, till, open, finished))));
        var comparisons = 0;
        while (!tills.IsCompleted)
        {
            var (board, reference) = await BothAsync(h, branch);
            Assert.Equal(reference, board);
            await AssertConsistentAsync(h, branch);
            comparisons++;
        }
        await tills;

        Assert.True(comparisons > 0);
        var (after, afterReference) = await BothAsync(h, branch);
        Assert.Equal(afterReference, after);
        Assert.Equal(open.Order(), after.Order());
        Assert.Equal(6, finished.Count);
        Assert.DoesNotContain(after, finished.Contains);
    }
}
