using Mediator;
using Microsoft.EntityFrameworkCore;
using Vietstar.Application;
using Vietstar.Database;
using Vietstar.Database.Pipeline;
using Vietstar.Operations.Inventory;
using Vietstar.Operations.Persistence;
using Vietstar.Operations.Recipes;
using Vietstar.Operations.Sales.Persistence;
using Vietstar.SharedKernel;

namespace Vietstar.Operations.Sales.Features;

/// <summary>
/// Starts preparing a line (US-POS-030): the line moves from created to preparing by a conditional update, so of two
/// baristas only one succeeds. The recipes that apply at the branch now, the variant's and each modifier's (PBD-01,
/// BR-POS-033), are deducted once, line quantity times each recipe line that applies to the order's service mode
/// (PBD-10, BR-POS-035, 036), in the same transaction (BR-POS-039, 040); each movement names its recipe version.
/// Payment is not required; stock may go negative (BR-POS-045).
/// </summary>
public sealed record StartLinePreparation(Guid LineId, string? IdempotencyKey = null)
    : IAppCommand<OrderView>, IIdempotentCommand, IBranchResourceRequest
{
    static string IAppCommand<OrderView>.Name => "operations.order_line.start_preparation";

    string? IIdempotentCommand.IdempotencyKey => string.IsNullOrEmpty(IdempotencyKey) ? null : IdempotencyKey;

    public byte[] CanonicalRequest() => CanonicalJson.Array().Text(LineId.ToString("D")).EndArray().ToUtf8Bytes();
}

internal sealed class StartLinePreparationAuthorizer(IAccessControl access, DatabaseSession session) : IRequestAuthorizer<StartLinePreparation>
{
    public async ValueTask AuthorizeAsync(StartLinePreparation request, OperationContext context, CancellationToken cancellationToken)
    {
        var branch = await SalesBook.BranchOfLineAsync(session, request.LineId, cancellationToken).ConfigureAwait(false);
        await OperationsAccess.RequireForResourceAsync(access, context, OperationsPermissions.OrdersPrepare, branch, GrantLock.Shared, cancellationToken)
            .ConfigureAwait(false);
    }
}

internal sealed class StartLinePreparationHandler(DatabaseSession session, AuditLog audit, IRequestContext request, IClock clock)
    : ICommandHandler<StartLinePreparation, OrderView>
{
    public async ValueTask<OrderView> Handle(StartLinePreparation command, CancellationToken cancellationToken)
    {
        var now = clock.UtcNow;
        var barista = OperationsAccess.Staff(request.Current);
        var started = await LineTransitions.MoveAsync(session, command.LineId, "preparing", "created",
            "preparation_started_at = $3, preparation_started_by = $4", now, barista, cancellationToken).ConfigureAwait(false);
        var variant = await RecipeBook.ApplyingAsync(session, RecipeSubject.Variant(started.VariantId), started.BranchId, cancellationToken).ConfigureAwait(false)
            ?? throw new VietstarException(ErrorCode.FailedPrecondition, "the variant has no recipe");
        await using (var stamp = session.Sql("UPDATE operations_order_lines SET recipe_id = $2 WHERE id = $1").With(command.LineId).With(variant.Id))
        {
            await stamp.ExecuteNonQueryAsync(cancellationToken).ConfigureAwait(false);
        }
        var db = session.Db<OperationsDbContext>();
        var mode = ServiceModeSets.OfOrder(await db.Set<OrderRow>().Where(x => x.Id == started.OrderId).Select(x => x.ServiceMode)
            .SingleAsync(cancellationToken).ConfigureAwait(false));
        var modifiers = await db.Set<OrderLineModifierRow>().Where(x => x.OrderLineId == command.LineId).OrderBy(x => x.Position)
            .Select(x => x.ModifierId).ToListAsync(cancellationToken).ConfigureAwait(false);
        var recipes = new List<CurrentRecipe> { variant };
        foreach (var modifier in modifiers)
        {
            // A modifier without a recipe consumes nothing (AC-US-POS-014-02).
            if (await RecipeBook.ApplyingAsync(session, RecipeSubject.Modifier(modifier), started.BranchId, cancellationToken).ConfigureAwait(false) is { } own)
            {
                recipes.Add(own);
            }
        }
        var drafts = recipes.SelectMany(recipe => recipe.Lines.Where(line => (line.Modes & mode) != ServiceModes.None).Select(line =>
            new MovementDraft(started.BranchId, line.IngredientId, StockMovementTypes.SaleConsumption, -line.Quantity.Times(started.Quantity), "order",
                started.OrderId, now, barista)
            {
                SourceLineId = command.LineId,
                RecipeId = recipe.Id,
            })).ToList();
        await StockLedger.PostAsync(session, drafts, now, cancellationToken).ConfigureAwait(false);
        await audit.AppendAsync(new AuditEntry("operations.order_line.preparation_started", "operations.order_line", command.LineId)
        {
            BranchId = started.BranchId,
            Detail = new LineMovedDetail(started.OrderId, drafts.Count),
        }, cancellationToken).ConfigureAwait(false);
        return await SalesBook.ViewAsync(session, started.OrderId, cancellationToken).ConfigureAwait(false);
    }
}

internal sealed record MovedLine(Guid OrderId, Guid BranchId, Guid VariantId, int Quantity);

internal static class LineTransitions
{
    /// <summary>
    /// Moves a line from <paramref name="from"/> to <paramref name="to"/> with one conditional update (ADR 0012, point
    /// 4): a concurrent mover waits on the row and then finds it moved. NOT_FOUND for an unknown line,
    /// FAILED_PRECONDITION for a line in another state. <paramref name="set"/> uses $3 (time), $4 (actor), $5 (date).
    /// </summary>
    public static async Task<MovedLine> MoveAsync(
        DatabaseSession session, Guid line, string to, string from, string set, DateTimeOffset now, Guid actor,
        CancellationToken cancellationToken, DateOnly? date = null)
    {
        await using (var command = session.Sql(
            $"""
            UPDATE operations_order_lines SET status = $2, {set}, version = version + 1
            WHERE id = $1 AND status = $6
            RETURNING order_id, branch_id, variant_id, quantity
            """))
        {
            command.With(line).With(to).With(now).With(actor);
            command.With(date ?? default).With(from);
            await using var reader = await command.ExecuteReaderAsync(cancellationToken).ConfigureAwait(false);
            if (await reader.ReadAsync(cancellationToken).ConfigureAwait(false))
            {
                var moved = new MovedLine(reader.GetGuid(0), reader.GetGuid(1), reader.GetGuid(2), reader.GetInt32(3));
                await reader.CloseAsync().ConfigureAwait(false);
                await TouchOrderAsync(session, moved.OrderId, now, cancellationToken).ConfigureAwait(false);
                return moved;
            }
        }
        await using var exists = session.Sql("SELECT 1 FROM operations_order_lines WHERE id = $1").With(line);
        throw await exists.ExecuteScalarAsync(cancellationToken).ConfigureAwait(false) is null
            ? new VietstarException(ErrorCode.NotFound)
            : new VietstarException(ErrorCode.FailedPrecondition, $"the line is not {from}");
    }

    private static async Task TouchOrderAsync(DatabaseSession session, Guid order, DateTimeOffset now, CancellationToken cancellationToken)
    {
        await using var command = session.Sql("UPDATE operations_orders SET version = version + 1, updated_at = $2 WHERE id = $1").With(order).With(now);
        await command.ExecuteNonQueryAsync(cancellationToken).ConfigureAwait(false);
    }
}

/// <summary>Audit detail of a line transition: its order and the stock movements it wrote (ADR 0015).</summary>
public sealed record LineMovedDetail(Guid OrderId, int StockMovements) : IAuditDetail;
