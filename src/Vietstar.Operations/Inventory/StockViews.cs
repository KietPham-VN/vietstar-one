using Vietstar.Database;
using Vietstar.Operations.Inventory.Persistence;
using Vietstar.SharedKernel;

namespace Vietstar.Operations.Inventory;

/// <summary>Stock as other areas and the inventory queries read it.</summary>
internal static class StockViews
{
    public static StockMovementView Of(StockMovementRow row) => new(
        row.Id, row.BranchId, row.IngredientId, row.MovementType, Quantity.FromDecimal(row.Quantity).Milli,
        Quantity.FromDecimal(row.BalanceAfter).Milli, row.EnteredQuantity is { } entered ? Quantity.FromDecimal(entered).Milli : null,
        row.EnteredUnit is { } unit ? ParseEntered(unit) : null, row.UnitCost is { } cost ? UnitCost.FromDecimal(cost).Micro : null,
        row.SourceType, row.SourceId, row.SourceLineId, row.RecipeId, row.OccurredAt, row.RecordedAt, row.ActorId, row.Reference, row.Note,
        row.PackUnitId, row.PackFactor is { } factor ? Quantity.FromDecimal(factor).Milli : null);

    public static async Task<IReadOnlyList<StockBalanceView>> BalancesAsync(DatabaseSession session, Guid branch, CancellationToken cancellationToken)
    {
        var balances = new List<StockBalanceView>();
        await using var command = session.Sql(
            """
            SELECT b.ingredient_id, i.name, i.base_unit, b.quantity
            FROM operations_stock_balances b JOIN operations_ingredients i ON i.id = b.ingredient_id
            WHERE b.branch_id = $1 ORDER BY i.name, i.id
            """).With(branch);
        await using var reader = await command.ExecuteReaderAsync(cancellationToken).ConfigureAwait(false);
        while (await reader.ReadAsync(cancellationToken).ConfigureAwait(false))
        {
            var quantity = Quantity.FromDecimal(reader.GetDecimal(3));
            balances.Add(new StockBalanceView(reader.GetGuid(0), reader.GetString(1), Units.ParseBase(reader.GetString(2)), quantity.Milli, quantity.IsNegative));
        }
        return balances;
    }

    private static EnteredUnit ParseEntered(string code) =>
        Enum.GetValues<EnteredUnit>().FirstOrDefault(u => u.Code() == code, (EnteredUnit)(-1)) is var unit && Enum.IsDefined(unit)
            ? unit
            : throw new VietstarException(ErrorCode.Internal, "unknown entered unit");
}
