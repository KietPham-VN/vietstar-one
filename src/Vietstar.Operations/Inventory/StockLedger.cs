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
/// (BR-POS-045, 046). The balance statements of one call travel as one batch: the server still runs them one after
/// the other in that order, so the locks are taken as before, without a round trip between them while they are held.
/// </summary>
internal static class StockLedger
{
    private const string UpsertSql =
        """
        INSERT INTO operations_stock_balances (branch_id, ingredient_id, quantity, updated_at) VALUES ($1, $2, $3, $4)
        ON CONFLICT (branch_id, ingredient_id)
        DO UPDATE SET quantity = operations_stock_balances.quantity + excluded.quantity, updated_at = excluded.updated_at
        RETURNING quantity
        """;

    public static async Task<IReadOnlyList<StockMovementView>> PostAsync(
        DatabaseSession session, IReadOnlyList<MovementDraft> drafts, DateTimeOffset recordedAt, CancellationToken cancellationToken)
    {
        var rows = new List<StockMovementRow>(drafts.Count);
        var ordered = drafts.OrderBy(d => d.BranchId).ThenBy(d => d.IngredientId).ToList();
        var balances = await BalancesAfterAsync(session, ordered, recordedAt, cancellationToken).ConfigureAwait(false);
        foreach (var (draft, balance) in ordered.Zip(balances))
        {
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

    /// <summary>Changes the balance of each draft, in the order given, and returns the balance each change left.</summary>
    private static async Task<List<decimal>> BalancesAfterAsync(
        DatabaseSession session, List<MovementDraft> ordered, DateTimeOffset recordedAt, CancellationToken cancellationToken)
    {
        var balances = new List<decimal>(ordered.Count);
        if (ordered.Count == 0)
        {
            return balances;
        }
        await using var upserts = session.Batch([.. ordered.Select(_ => UpsertSql)]);
        for (var i = 0; i < ordered.Count; i++)
        {
            var parameters = upserts.BatchCommands[i].Parameters;
            parameters.AddWithValue(ordered[i].BranchId);
            parameters.AddWithValue(ordered[i].IngredientId);
            parameters.AddWithValue(ordered[i].Quantity.Value);
            parameters.AddWithValue(recordedAt);
        }
        await using var reader = await upserts.ExecuteReaderAsync(cancellationToken).ConfigureAwait(false);
        do
        {
            if (!await reader.ReadAsync(cancellationToken).ConfigureAwait(false))
            {
                throw new InvalidOperationException("A stock balance statement returned no balance.");
            }
            balances.Add(reader.GetDecimal(0));
        }
        while (await reader.NextResultAsync(cancellationToken).ConfigureAwait(false));
        return balances.Count == ordered.Count
            ? balances
            : throw new InvalidOperationException("The stock balance statements returned another number of balances than movements.");
    }
}
