using Microsoft.EntityFrameworkCore;
using Vietstar.Database;
using Vietstar.Operations.Persistence;
using Vietstar.Operations.Sales.Persistence;
using Vietstar.SharedKernel;

namespace Vietstar.Operations.Sales;

/// <summary>The order state that payments and authorizers need, inside the caller's transaction (ADR 0012, point 3).</summary>
internal sealed record LockedOrder(Guid Id, Guid BranchId, string PaymentStatus, long Total, int LineCount);

internal static class SalesBook
{
    public const string Unpaid = PaymentStatuses.Unpaid;

    /// <summary>The stored branch of an order, or null when it does not exist (ADR 0014, point 5).</summary>
    public static async Task<Guid?> BranchOfOrderAsync(DatabaseSession session, Guid order, CancellationToken cancellationToken)
    {
        await using var command = session.Sql("SELECT branch_id FROM operations_orders WHERE id = $1").With(order);
        return await command.ExecuteScalarAsync(cancellationToken).ConfigureAwait(false) as Guid?;
    }

    /// <summary>The stored branch of an order line, or null when it does not exist.</summary>
    public static async Task<Guid?> BranchOfLineAsync(DatabaseSession session, Guid line, CancellationToken cancellationToken)
    {
        await using var command = session.Sql("SELECT branch_id FROM operations_order_lines WHERE id = $1").With(line);
        return await command.ExecuteScalarAsync(cancellationToken).ConfigureAwait(false) as Guid?;
    }

    /// <summary>Locks the order row (<c>FOR UPDATE</c>, until commit); NOT_FOUND if unknown.</summary>
    public static async Task<LockedOrder> LockOrderAsync(DatabaseSession session, Guid order, CancellationToken cancellationToken)
    {
        await using var command = session.Sql(
            """
            SELECT o.id, o.branch_id, o.payment_status, o.total, (SELECT count(*) FROM operations_order_lines l WHERE l.order_id = o.id)::int
            FROM operations_orders o WHERE o.id = $1 FOR UPDATE
            """).With(order);
        await using var reader = await command.ExecuteReaderAsync(cancellationToken).ConfigureAwait(false);
        return await reader.ReadAsync(cancellationToken).ConfigureAwait(false)
            ? new LockedOrder(reader.GetGuid(0), reader.GetGuid(1), reader.GetString(2), reader.GetInt64(3), reader.GetInt32(4))
            : throw new VietstarException(ErrorCode.NotFound);
    }

    /// <summary>Marks a locked order paid.</summary>
    public static async Task MarkPaidAsync(DatabaseSession session, Guid order, DateTimeOffset now, CancellationToken cancellationToken)
    {
        await using var command = session.Sql(
            "UPDATE operations_orders SET payment_status = 'paid', version = version + 1, updated_at = $2 WHERE id = $1 AND payment_status = 'unpaid'")
            .With(order).With(now);
        if (await command.ExecuteNonQueryAsync(cancellationToken).ConfigureAwait(false) != 1)
        {
            throw new VietstarException(ErrorCode.FailedPrecondition, "the order is already paid");
        }
    }

    /// <summary>The order as the POS shows it, read from the database (never from tracked entities).</summary>
    public static async Task<OrderView> ViewAsync(DatabaseSession session, Guid order, CancellationToken cancellationToken)
    {
        var db = session.Db<OperationsDbContext>();
        var row = await db.Set<OrderRow>().AsNoTracking().SingleOrDefaultAsync(x => x.Id == order, cancellationToken).ConfigureAwait(false)
            ?? throw new VietstarException(ErrorCode.NotFound);
        var lines = await db.Set<OrderLineRow>().AsNoTracking().Where(x => x.OrderId == order).OrderBy(x => x.LineNo)
            .ToListAsync(cancellationToken).ConfigureAwait(false);
        return Of(row, lines, await ModifiersAsync(session, lines, cancellationToken).ConfigureAwait(false));
    }

    /// <summary>The modifiers stored on the lines, by line, in their order.</summary>
    public static async Task<ILookup<Guid, OrderLineModifierRow>> ModifiersAsync(
        DatabaseSession session, IReadOnlyCollection<OrderLineRow> lines, CancellationToken cancellationToken)
    {
        var ids = lines.Select(l => l.Id).ToList();
        return (await session.Db<OperationsDbContext>().Set<OrderLineModifierRow>().AsNoTracking()
            .Where(m => ids.Contains(m.OrderLineId)).OrderBy(m => m.Position)
            .ToListAsync(cancellationToken).ConfigureAwait(false)).ToLookup(m => m.OrderLineId);
    }

    public static OrderView Of(OrderRow row, IReadOnlyList<OrderLineRow> lines, ILookup<Guid, OrderLineModifierRow> modifiers) => new(
        row.Id, row.BranchId, row.Number, row.BusinessDate, row.Ticket, row.ServiceMode, row.Label, row.PaymentStatus,
        Fulfillment(lines), row.Total, row.ShiftId, row.CreatedBy, row.CreatedAt, row.Version,
        [
            .. lines.Select(l => new OrderLineView(l.Id, l.LineNo, l.VariantId, l.ItemName, l.VariantName, l.UnitPrice, l.Quantity, l.Amount,
                l.Note, l.Status, l.RecipeId, l.PreparationStartedAt, l.PreparationStartedBy, l.PreparedAt, l.PreparedBy, l.ServedAt,
                l.ServedBy, l.Version, [.. modifiers[l.Id].Select(m => new OrderLineModifierView(m.ModifierId, m.Name, m.Price))])),
        ]);

    private static string Fulfillment(IReadOnlyList<OrderLineRow> lines)
    {
        if (lines.Count == 0 || lines.All(l => l.Status == LineStatuses.Created))
        {
            return LineStatuses.Created;
        }
        if (lines.All(l => l.Status == LineStatuses.Served))
        {
            return LineStatuses.Served;
        }
        return lines.All(l => l.Status is LineStatuses.Prepared or LineStatuses.Served) ? LineStatuses.Prepared : LineStatuses.Preparing;
    }
}
