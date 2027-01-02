using Vietstar.Database;
using Vietstar.Database.Pipeline;
using Vietstar.SharedKernel;

namespace Vietstar.Operations.Sales.Features;

internal sealed record MovedLine(Guid OrderId, Guid BranchId, Guid VariantId, int Quantity, bool HasRecipe);

internal static class LineTransitions
{
    /// <summary>
    /// Moves a line from <paramref name="from"/> to <paramref name="to"/> with one conditional update (ADR 0012, point
    /// 4): a concurrent mover waits on the row and then finds it moved. NOT_FOUND for an unknown line,
    /// FAILED_PRECONDITION for a line outside the allowed states. <paramref name="set"/> uses $3 (time), $4 (actor), $5 (date).
    /// </summary>
    public static async Task<MovedLine> MoveAsync(
        DatabaseSession session, Guid line, string to, string from, string set, DateTimeOffset now, Guid actor,
        CancellationToken cancellationToken, DateOnly? date = null, string? alternativeFrom = null)
    {
        await using (var command = session.Sql(
            $"""
            UPDATE operations_order_lines SET status = $2, {set}, version = version + 1
            WHERE id = $1 AND status IN ($6, $7)
            RETURNING order_id, branch_id, variant_id, quantity, recipe_id IS NOT NULL
            """))
        {
            command.With(line).With(to).With(now).With(actor);
            command.With(date ?? default).With(from).With(alternativeFrom ?? from);
            await using var reader = await command.ExecuteReaderAsync(cancellationToken).ConfigureAwait(false);
            if (await reader.ReadAsync(cancellationToken).ConfigureAwait(false))
            {
                var moved = new MovedLine(reader.GetGuid(0), reader.GetGuid(1), reader.GetGuid(2), reader.GetInt32(3), reader.GetBoolean(4));
                await reader.CloseAsync().ConfigureAwait(false);
                await TouchOrderAsync(session, moved.OrderId, now, cancellationToken).ConfigureAwait(false);
                return moved;
            }
        }
        await using var exists = session.Sql("SELECT 1 FROM operations_order_lines WHERE id = $1").With(line);
        throw await exists.ExecuteScalarAsync(cancellationToken).ConfigureAwait(false) is null
            ? new VietstarException(ErrorCode.NotFound)
            : new VietstarException(ErrorCode.FailedPrecondition, $"the line cannot move to {to} from its current state");
    }

    private static async Task TouchOrderAsync(DatabaseSession session, Guid order, DateTimeOffset now, CancellationToken cancellationToken)
    {
        await using var command = session.Sql("UPDATE operations_orders SET version = version + 1, updated_at = $2 WHERE id = $1").With(order).With(now);
        await command.ExecuteNonQueryAsync(cancellationToken).ConfigureAwait(false);
    }
}

/// <summary>Audit detail of a line transition: its order and the stock movements it wrote (ADR 0015).</summary>
public sealed record LineMovedDetail(Guid OrderId, int StockMovements) : IAuditDetail;
