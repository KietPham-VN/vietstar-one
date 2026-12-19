using Microsoft.EntityFrameworkCore;
using Vietstar.Database;
using Vietstar.Operations.Menu.Persistence;
using Vietstar.Operations.Persistence;
using Vietstar.Operations.Recipes;
using Vietstar.SharedKernel;

namespace Vietstar.Operations.Menu;

/// <summary>A variant the branch may sell, with the names and effective price to store on an order line (BR-POS-017, 022).</summary>
internal sealed record SellableVariant(Guid VariantId, Guid ItemId, string ItemName, string VariantName, long Price);

/// <summary>A modifier as a branch offers it with an item: its group's limits, its price and whether it is sold out there.</summary>
internal sealed record OfferedModifier(
    Guid ItemId, Guid GroupId, string GroupName, int MinSelected, int MaxSelected, Guid ModifierId, string Name, long Price, bool SoldOut);

/// <summary>What other areas need of the menu, inside the caller's transaction (ADR 0012, point 3).</summary>
internal static class MenuCatalog
{
    /// <summary>
    /// The variant if it is sellable at the branch now (BR-POS-015), otherwise null: listed and not sold out (BR-POS-016),
    /// active with its item and category, with a recipe. The price is the effective one: the branch's, else the default
    /// (BR-POS-011).
    /// </summary>
    public static async Task<SellableVariant?> SellableAsync(DatabaseSession session, Guid branch, Guid variant, CancellationToken cancellationToken)
    {
        SellableVariant? found = null;
        await using (var command = session.Sql(
            """
            SELECT v.id, i.id, i.name, v.name, coalesce(p.price, v.default_price)
            FROM operations_menu_variants v
            JOIN operations_menu_items i ON i.id = v.item_id
            JOIN operations_menu_categories c ON c.id = i.category_id
            JOIN operations_branch_menu_items b ON b.item_id = i.id AND b.branch_id = $1
            LEFT JOIN operations_branch_variant_prices p ON p.branch_id = $1 AND p.variant_id = v.id
            WHERE v.id = $2 AND v.status = 'active' AND i.status = 'active' AND c.status = 'active' AND NOT b.sold_out
            """).With(branch).With(variant))
        {
            await using var reader = await command.ExecuteReaderAsync(cancellationToken).ConfigureAwait(false);
            if (await reader.ReadAsync(cancellationToken).ConfigureAwait(false))
            {
                found = new SellableVariant(reader.GetGuid(0), reader.GetGuid(1), reader.GetString(2), reader.GetString(3), reader.GetInt64(4));
            }
        }
        return found is not null && (await RecipeBook.VariantsWithRecipeAsync(session, [variant], cancellationToken).ConfigureAwait(false)).Contains(variant)
            ? found
            : null;
    }

    /// <summary>
    /// The modifiers the branch offers with its listed items, or with one item: active groups attached to the item, their
    /// active modifiers, in the item's group order and the group's modifier order.
    /// </summary>
    public static async Task<IReadOnlyList<OfferedModifier>> OfferedAsync(DatabaseSession session, Guid branch, Guid? item, CancellationToken cancellationToken)
    {
        var db = session.Db<OperationsDbContext>();
        var offered =
            from attached in db.Set<ItemModifierGroupRow>()
            join listed in db.Set<BranchItemRow>() on attached.ItemId equals listed.ItemId
            join g in db.Set<ModifierGroupRow>() on attached.GroupId equals g.Id
            join m in db.Set<ModifierRow>() on g.Id equals m.GroupId
            where listed.BranchId == branch && g.Status == MenuStatus.Active && m.Status == MenuStatus.Active && (item == null || attached.ItemId == item)
            orderby attached.ItemId, attached.Position, m.Position
            select new OfferedModifier(attached.ItemId, g.Id, g.Name, g.MinSelected, g.MaxSelected, m.Id, m.Name, m.Price,
                db.Set<BranchModifierRow>().Any(s => s.BranchId == branch && s.ModifierId == m.Id));
        return await offered.ToListAsync(cancellationToken).ConfigureAwait(false);
    }

    /// <summary>
    /// Checks the modifiers chosen for a line of the item (BR-POS-019, AC-US-POS-008-02, 008-03): each offered with the
    /// item, none twice, none sold out at the branch, and each group's count within its limits. Returns them in the
    /// item's order.
    /// </summary>
    public static async Task<IReadOnlyList<OfferedModifier>> ChooseAsync(
        DatabaseSession session, Guid branch, Guid item, IReadOnlyCollection<Guid> chosen, CancellationToken cancellationToken)
    {
        var offered = await OfferedAsync(session, branch, item, cancellationToken).ConfigureAwait(false);
        if (chosen.Distinct().Count() != chosen.Count || chosen.Any(id => offered.All(o => o.ModifierId != id)))
        {
            throw new VietstarException(ErrorCode.InvalidInput, "a modifier is not offered with this item");
        }
        var picked = offered.Where(o => chosen.Contains(o.ModifierId)).ToList();
        if (picked.Find(o => o.SoldOut) is { } soldOut)
        {
            throw new VietstarException(ErrorCode.FailedPrecondition, $"{soldOut.Name} is sold out at this branch");
        }
        var outside = offered.Select(o => (o.GroupId, o.GroupName, o.MinSelected, o.MaxSelected)).Distinct()
            .FirstOrDefault(g => picked.Count(p => p.GroupId == g.GroupId) is var count && (count < g.MinSelected || count > g.MaxSelected));
        if (outside.GroupName is not null)
        {
            throw new VietstarException(ErrorCode.InvalidInput, $"{outside.GroupName} takes {outside.MinSelected} to {outside.MaxSelected} choices");
        }
        return picked;
    }

    /// <summary>Locks a variant (<c>FOR UPDATE</c>) so that its recipe versions are numbered one at a time; NOT_FOUND if unknown.</summary>
    /// <summary>"Item size" for each variant and the name of each modifier, by id.</summary>
    public static async Task<Dictionary<Guid, string>> NamesAsync(
        DatabaseSession session, IReadOnlyCollection<Guid> variants, IReadOnlyCollection<Guid> modifiers, CancellationToken cancellationToken)
    {
        var db = session.Db<OperationsDbContext>();
        var names = await (from v in db.Set<VariantRow>()
                           join i in db.Set<ItemRow>() on v.ItemId equals i.Id
                           where variants.Contains(v.Id)
                           select new { v.Id, Name = i.Name + " " + v.Name }).ToDictionaryAsync(x => x.Id, x => x.Name, cancellationToken).ConfigureAwait(false);
        foreach (var modifier in await db.Set<ModifierRow>().Where(m => modifiers.Contains(m.Id)).Select(m => new { m.Id, m.Name })
            .ToListAsync(cancellationToken).ConfigureAwait(false))
        {
            names[modifier.Id] = modifier.Name;
        }
        return names;
    }

    public static Task LockVariantAsync(DatabaseSession session, Guid variant, CancellationToken cancellationToken) =>
        RowLocks.ExistingAsync(session.Sql("SELECT 1 FROM operations_menu_variants WHERE id = $1 FOR UPDATE").With(variant), cancellationToken);
}
