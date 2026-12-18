using Vietstar.Database;

namespace Vietstar.Operations.Recipes;

/// <summary>The recipe version used at preparation and the quantity of each ingredient per item.</summary>
internal sealed record CurrentRecipe(Guid Id, int Version, IReadOnlyList<(Guid IngredientId, Quantity Quantity)> Lines);

/// <summary>What other areas need of recipes, inside the caller's transaction (ADR 0012, point 3).</summary>
internal static class RecipeBook
{
    /// <summary>The variant's current company recipe (the highest published version, BR-POS-033), or null.</summary>
    public static async Task<CurrentRecipe?> CurrentAsync(DatabaseSession session, Guid variant, CancellationToken cancellationToken)
    {
        Guid? id = null;
        var version = 0;
        var lines = new List<(Guid, Quantity)>();
        await using var command = session.Sql(
            """
            SELECT r.id, r.version, l.ingredient_id, l.quantity
            FROM operations_recipes r JOIN operations_recipe_lines l ON l.recipe_id = r.id
            WHERE r.id = (SELECT id FROM operations_recipes WHERE variant_id = $1 ORDER BY version DESC LIMIT 1)
            ORDER BY l.line_no
            """).With(variant);
        await using var reader = await command.ExecuteReaderAsync(cancellationToken).ConfigureAwait(false);
        while (await reader.ReadAsync(cancellationToken).ConfigureAwait(false))
        {
            id = reader.GetGuid(0);
            version = reader.GetInt32(1);
            lines.Add((reader.GetGuid(2), Quantity.FromDecimal(reader.GetDecimal(3))));
        }
        return id is { } found ? new CurrentRecipe(found, version, lines) : null;
    }

    /// <summary>Which of the variants have a published recipe.</summary>
    public static async Task<HashSet<Guid>> VariantsWithRecipeAsync(
        DatabaseSession session, IReadOnlyCollection<Guid> variants, CancellationToken cancellationToken)
    {
        var found = new HashSet<Guid>();
        if (variants.Count == 0)
        {
            return found;
        }
        await using var command = session.Sql("SELECT DISTINCT variant_id FROM operations_recipes WHERE variant_id = ANY($1)").With(variants.ToArray());
        await using var reader = await command.ExecuteReaderAsync(cancellationToken).ConfigureAwait(false);
        while (await reader.ReadAsync(cancellationToken).ConfigureAwait(false))
        {
            found.Add(reader.GetGuid(0));
        }
        return found;
    }
}
