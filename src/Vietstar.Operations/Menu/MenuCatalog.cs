using Vietstar.Database;
using Vietstar.Operations.Recipes;
using Vietstar.SharedKernel;

namespace Vietstar.Operations.Menu;

/// <summary>A variant the branch may sell, with the names and price to store on an order line (BR-POS-017, 022).</summary>
internal sealed record SellableVariant(Guid VariantId, string ItemName, string VariantName, long Price);

/// <summary>What other areas need of the menu, inside the caller's transaction (ADR 0012, point 3).</summary>
internal static class MenuCatalog
{
    /// <summary>The variant if it is sellable at the branch now (BR-POS-015), otherwise null. The server's price.</summary>
    public static async Task<SellableVariant?> SellableAsync(DatabaseSession session, Guid branch, Guid variant, CancellationToken cancellationToken)
    {
        SellableVariant? found = null;
        await using (var command = session.Sql(
            """
            SELECT v.id, i.name, v.name, v.default_price
            FROM operations_menu_variants v
            JOIN operations_menu_items i ON i.id = v.item_id
            JOIN operations_menu_categories c ON c.id = i.category_id
            JOIN operations_branch_menu_items b ON b.item_id = i.id AND b.branch_id = $1
            WHERE v.id = $2 AND v.status = 'active' AND i.status = 'active' AND c.status = 'active'
            """).With(branch).With(variant))
        {
            await using var reader = await command.ExecuteReaderAsync(cancellationToken).ConfigureAwait(false);
            if (await reader.ReadAsync(cancellationToken).ConfigureAwait(false))
            {
                found = new SellableVariant(reader.GetGuid(0), reader.GetString(1), reader.GetString(2), reader.GetInt64(3));
            }
        }
        return found is not null && (await RecipeBook.VariantsWithRecipeAsync(session, [variant], cancellationToken).ConfigureAwait(false)).Contains(variant)
            ? found
            : null;
    }

    /// <summary>Locks a variant (<c>FOR UPDATE</c>) so that its recipe versions are numbered one at a time; NOT_FOUND if unknown.</summary>
    public static async Task LockVariantAsync(DatabaseSession session, Guid variant, CancellationToken cancellationToken)
    {
        await using var command = session.Sql("SELECT 1 FROM operations_menu_variants WHERE id = $1 FOR UPDATE").With(variant);
        if (await command.ExecuteScalarAsync(cancellationToken).ConfigureAwait(false) is null)
        {
            throw new VietstarException(ErrorCode.NotFound);
        }
    }
}
