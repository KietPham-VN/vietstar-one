using Mediator;
using Npgsql;
using Vietstar.Application;
using Vietstar.Database;
using Vietstar.Operations.Branches;
using Vietstar.Operations.Inventory;
using Vietstar.SharedKernel;

namespace Vietstar.Operations.Reporting.Features;

/// <summary>The figures of a branch for a business date (AC-US-POS-062-05 for the totals of the slice).</summary>
public sealed record GetDailyFigures(Guid BranchId, DateOnly BusinessDate) : IAppQuery<DailyFigures>, IBranchRequest
{
    static string IAppQuery<DailyFigures>.Name => "operations.figures.daily";
}

internal sealed class GetDailyFiguresAuthorizer(IAccessControl access) : IRequestAuthorizer<GetDailyFigures>
{
    public ValueTask AuthorizeAsync(GetDailyFigures request, OperationContext context, CancellationToken cancellationToken) =>
        OperationsAccess.RequireAtBranchAsync(access, context, OperationsPermissions.ReportsSales, request.BranchId, GrantLock.None, cancellationToken);
}

/// <summary>
/// Reads the transaction tables in the query's repeatable-read snapshot, so every total and its list agree. The totals
/// are summed from the lists, never computed separately.
/// </summary>
internal sealed class GetDailyFiguresHandler(DatabaseSession session) : IQueryHandler<GetDailyFigures, DailyFigures>
{
    private const string LineColumns =
        "SELECT l.id, l.order_id, o.number, l.item_name, l.variant_name, l.quantity, l.amount, l.status " +
        "FROM operations_order_lines l JOIN operations_orders o ON o.id = l.order_id";

    public async ValueTask<DailyFigures> Handle(GetDailyFigures query, CancellationToken cancellationToken)
    {
        var branch = query.BranchId;
        var date = query.BusinessDate;
        await BranchDirectory.RequireExistingAsync(session, branch, cancellationToken).ConfigureAwait(false);
        // Basis 1: orders created on the date with at least one line (no line is canceled before 06.5).
        var bookings = await ReadAsync(session.Sql(
            """
            SELECT o.id, o.number, o.ticket, o.total, o.created_at FROM operations_orders o
            WHERE o.branch_id = $1 AND o.business_date = $2 AND EXISTS (SELECT 1 FROM operations_order_lines l WHERE l.order_id = o.id)
            ORDER BY o.number
            """).With(branch).With(date),
            r => new BookedOrder(r.GetGuid(0), r.GetInt64(1), r.GetInt32(2), r.GetInt64(3), r.GetFieldValue<DateTimeOffset>(4)), cancellationToken)
            .ConfigureAwait(false);
        // Basis 2: lines served on the date.
        var served = await LinesAsync($"{LineColumns} WHERE l.branch_id = $1 AND l.status = 'served' AND l.served_business_date = $2 ORDER BY o.number, l.line_no",
            date, cancellationToken).ConfigureAwait(false);
        // Basis 3: payments succeeded on the date (cash only before 06.6).
        var collections = await ReadAsync(session.Sql(
            """
            SELECT p.id, p.order_id, o.number, p.method, p.amount, p.succeeded_at FROM operations_payments p
            JOIN operations_orders o ON o.id = p.order_id
            WHERE p.branch_id = $1 AND p.business_date = $2 AND p.status = 'succeeded' ORDER BY p.succeeded_at, p.id
            """).With(branch).With(date),
            r => new CollectedPayment(r.GetGuid(0), r.GetGuid(1), r.GetInt64(2), r.GetString(3), r.GetInt64(4), r.GetFieldValue<DateTimeOffset>(5)),
            cancellationToken).ConfigureAwait(false);
        // Balances as of now.
        var prepaid = await LinesAsync($"{LineColumns} WHERE l.branch_id = $1 AND l.status <> 'served' AND o.payment_status = 'paid' ORDER BY o.number, l.line_no",
            null, cancellationToken).ConfigureAwait(false);
        var unpaid = await LinesAsync($"{LineColumns} WHERE l.branch_id = $1 AND l.status = 'served' AND o.payment_status = 'unpaid' ORDER BY o.number, l.line_no",
            null, cancellationToken).ConfigureAwait(false);
        var drawer = await ReadAsync(session.Sql(
            """
            SELECT e.id, e.entry_type, e.amount, e.payment_id, e.recorded_at FROM operations_cash_entries e
            JOIN operations_shifts s ON s.id = e.shift_id
            WHERE s.branch_id = $1 AND s.status = 'open' ORDER BY e.recorded_at, e.id
            """).With(branch),
            r => new DrawerEntry(r.GetGuid(0), r.GetString(1), r.GetInt64(2), r.IsDBNull(3) ? null : r.GetGuid(3), r.GetFieldValue<DateTimeOffset>(4)),
            cancellationToken).ConfigureAwait(false);
        var stock = await StockViews.BalancesAsync(session, branch, cancellationToken).ConfigureAwait(false);

        return new DailyFigures(branch, date, bookings.Count, Sum(bookings, b => b.Total), Sum(served, l => l.Amount), Sum(collections, c => c.Amount),
            Sum(prepaid, l => l.Amount), Sum(unpaid, l => l.Amount), drawer.Count == 0 ? null : Sum(drawer, e => e.Amount),
            bookings, served, collections, prepaid, unpaid, drawer, stock);

        Task<List<FigureLine>> LinesAsync(string sql, DateOnly? on, CancellationToken token)
        {
            var command = session.Sql(sql).With(branch);
            if (on is { } day)
            {
                command.With(day);
            }
            return ReadAsync(command, r => new FigureLine(r.GetGuid(0), r.GetGuid(1), r.GetInt64(2), r.GetString(3), r.GetString(4), r.GetInt32(5),
                r.GetInt64(6), r.GetString(7)), token);
        }
    }

    private static long Sum<T>(IEnumerable<T> rows, Func<T, long> amount) => rows.Aggregate(0L, (total, row) => checked(total + amount(row)));

    private static async Task<List<T>> ReadAsync<T>(NpgsqlCommand command, Func<NpgsqlDataReader, T> map, CancellationToken cancellationToken)
    {
        await using (command)
        {
            var rows = new List<T>();
            await using var reader = await command.ExecuteReaderAsync(cancellationToken).ConfigureAwait(false);
            while (await reader.ReadAsync(cancellationToken).ConfigureAwait(false))
            {
                rows.Add(map(reader));
            }
            return rows;
        }
    }
}
