using Vietstar.Database;

namespace Vietstar.Operations.Inventory;

internal sealed record IngredientInfo(Guid Id, string Name, BaseUnit BaseUnit, bool Active);

/// <summary>What other areas need of the ingredient list (ADR 0012, point 3).</summary>
internal static class IngredientCatalog
{
    public static async Task<Dictionary<Guid, IngredientInfo>> FindAsync(
        DatabaseSession session, IReadOnlyCollection<Guid> ids, CancellationToken cancellationToken)
    {
        var found = new Dictionary<Guid, IngredientInfo>();
        await using var command = session.Sql("SELECT id, name, base_unit, status FROM operations_ingredients WHERE id = ANY($1)").With(ids.ToArray());
        await using var reader = await command.ExecuteReaderAsync(cancellationToken).ConfigureAwait(false);
        while (await reader.ReadAsync(cancellationToken).ConfigureAwait(false))
        {
            var id = reader.GetGuid(0);
            found[id] = new IngredientInfo(id, reader.GetString(1), Units.ParseBase(reader.GetString(2)), reader.GetString(3) == "active");
        }
        return found;
    }
}
