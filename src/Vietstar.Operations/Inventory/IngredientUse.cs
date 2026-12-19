using Microsoft.EntityFrameworkCore;
using Vietstar.Database;
using Vietstar.Operations.Branches;
using Vietstar.Operations.Inventory.Persistence;
using Vietstar.Operations.Menu;
using Vietstar.Operations.Persistence;
using Vietstar.Operations.Recipes;

namespace Vietstar.Operations.Inventory;

/// <summary>Where an ingredient is used, for the checks of BR-POS-027 and 029.</summary>
internal static class IngredientUse
{
    /// <summary>Whether a stock movement, a recipe line of any version or a pack unit uses the ingredient.</summary>
    public static async Task<bool> AnyAsync(DatabaseSession session, Guid ingredient, CancellationToken cancellationToken)
    {
        var db = session.Db<OperationsDbContext>();
        return await db.Set<StockMovementRow>().AnyAsync(x => x.IngredientId == ingredient, cancellationToken).ConfigureAwait(false)
            || await db.Set<PackUnitRow>().AnyAsync(x => x.IngredientId == ingredient, cancellationToken).ConfigureAwait(false)
            || await RecipeBook.UseIngredientAsync(session, ingredient, cancellationToken).ConfigureAwait(false);
    }

    /// <summary>The recipes whose current version uses the ingredient, by name; a branch recipe ends with the branch code.</summary>
    public static async Task<IReadOnlyList<string>> CurrentRecipesAsync(DatabaseSession session, Guid ingredient, CancellationToken cancellationToken)
    {
        var uses = await RecipeBook.CurrentUsesAsync(session, ingredient, cancellationToken).ConfigureAwait(false);
        if (uses.Count == 0)
        {
            return [];
        }
        var names = await MenuCatalog.NamesAsync(session, [.. uses.Select(u => u.Subject.VariantId).OfType<Guid>()],
            [.. uses.Select(u => u.Subject.ModifierId).OfType<Guid>()], cancellationToken).ConfigureAwait(false);
        var codes = await BranchDirectory.CodesAsync(session, [.. uses.Select(u => u.BranchId).OfType<Guid>()], cancellationToken).ConfigureAwait(false);
        return [.. uses
            .Select(u => names[(u.Subject.VariantId ?? u.Subject.ModifierId)!.Value] + (u.BranchId is { } branch ? $" ({codes[branch]})" : string.Empty))
            .Order(StringComparer.Ordinal)];
    }
}
