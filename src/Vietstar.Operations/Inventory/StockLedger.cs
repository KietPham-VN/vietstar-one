using Vietstar.Database;
using Vietstar.Operations.Inventory.Persistence;
using Vietstar.Operations.Persistence;
using Vietstar.SharedKernel;

namespace Vietstar.Operations.Inventory;

/// <summary>A stock change to record: signed quantity in the base unit, its source and who caused it.</summary>
internal sealed record MovementDraft(
    Guid BranchId,
    Guid IngredientId,
    string Type,
    Quantity Quantity,
    string SourceType,
    Guid SourceId,
    DateTimeOffset OccurredAt,
    Guid ActorId)
{
    public Guid? SourceLineId { get; init; }
    public Guid? RecipeId { get; init; }
    public Quantity? Entered { get; init; }
    public EnteredUnit? EnteredUnit { get; init; }
    public UnitCost? UnitCost { get; init; }
    public Guid? PackUnitId { get; init; }
    public decimal? PackFactor { get; init; }
    public string? Reference { get; init; }
    public string? Note { get; init; }
}

/// <summary>
/// The only writer of stock (BR-POS-041, 042): each movement is inserted with its resulting balance, and the balance
/// row changes by an atomic upsert in the same transaction. Movements are posted in ascending ingredient order, so two
/// commands never wait on each other's balance rows in opposite order (ADR 0012, point 4). Stock may go negative
/// (BR-POS-045, 046).
/// </summary>
internal static class StockLedger
{
    public static async Task<IReadOnlyList<StockMovementView>> PostAsync(
        DatabaseSession session, IReadOnlyList<MovementDraft> drafts, DateTimeOffset recordedAt, CancellationToken cancellationToken)
    {
        var rows = new List<StockMovementRow>(drafts.Count);
        foreach (var draft in drafts.OrderBy(d => d.BranchId).ThenBy(d => d.IngredientId))
        {
            decimal balance;
            await using (var upsert = session.Sql(
                """
                INSERT INTO operations_stock_balances (branch_id, ingredient_id, quantity, updated_at) VALUES ($1, $2, $3, $4)
                ON CONFLICT (branch_id, ingredient_id)
                DO UPDATE SET quantity = operations_stock_balances.quantity + excluded.quantity, updated_at = excluded.updated_at
                RETURNING quantity
                """).With(draft.BranchId).With(draft.IngredientId).With(draft.Quantity.Value).With(recordedAt))
            {
                balance = (decimal)(await upsert.ExecuteScalarAsync(cancellationToken).ConfigureAwait(false))!;
            }
            rows.Add(new StockMovementRow
            {
                Id = UuidV7.New(),
                BranchId = draft.BranchId,
                IngredientId = draft.IngredientId,
                MovementType = draft.Type,
                Quantity = draft.Quantity.Value,
                BalanceAfter = balance,
                EnteredQuantity = draft.Entered?.Value,
                EnteredUnit = draft.EnteredUnit?.Code(),
                UnitCost = draft.UnitCost?.Value,
                SourceType = draft.SourceType,
                SourceId = draft.SourceId,
                SourceLineId = draft.SourceLineId,
                RecipeId = draft.RecipeId,
                PackUnitId = draft.PackUnitId,
                PackFactor = draft.PackFactor,
                OccurredAt = draft.OccurredAt,
                RecordedAt = recordedAt,
                ActorId = draft.ActorId,
                Reference = draft.Reference,
                Note = draft.Note,
            });
        }
        var db = session.Db<OperationsDbContext>();
        db.AddRange(rows);
        await db.SaveChangesAsync(cancellationToken).ConfigureAwait(false);
        return [.. rows.Select(StockViews.Of)];
    }
}
