using Microsoft.EntityFrameworkCore;
using Vietstar.Database;
using Vietstar.Operations.Menu.Persistence;
using Vietstar.Operations.Persistence;

namespace Vietstar.Operations.Menu;

/// <summary>The company menu's rows as views.</summary>
internal static class MenuViews
{
    public static MenuCategoryView Of(CategoryRow row) => new(row.Id, row.Name, row.Position, row.Status == MenuStatus.Active, row.Version);

    public static MenuItemView Of(ItemRow item, IEnumerable<VariantRow> variants, IEnumerable<ItemModifierGroupRow> groups) => new(
        item.Id, item.CategoryId, item.Name, item.Status == MenuStatus.Active, item.Version,
        [.. variants.OrderBy(v => v.Position).Select(v => new VariantView(v.Id, v.Name, v.DefaultPrice, v.Status == MenuStatus.Active))],
        [.. groups.OrderBy(g => g.Position).Select(g => g.GroupId)]);

    public static ModifierGroupView Of(ModifierGroupRow group, IEnumerable<ModifierRow> modifiers) => new(
        group.Id, group.Name, group.MinSelected, group.MaxSelected, group.Status == MenuStatus.Active, group.Version,
        [.. modifiers.OrderBy(m => m.Position).Select(m => new ModifierView(m.Id, m.Name, m.Price, m.Status == MenuStatus.Active))]);

    public static string Status(bool active) => active ? MenuStatus.Active : MenuStatus.Inactive;
}

/// <summary>
/// Reading and locking company menu records inside the caller's transaction. A change locks its record
/// (<c>FOR UPDATE</c>) and checks the version the caller read: NOT_FOUND, then CONCURRENCY_CONFLICT.
/// </summary>
internal static class MenuRecords
{
    /// <summary>
    /// Saves <paramref name="rows"/> of one table with a unique name, where a request may have swapped two names. The
    /// unique index is checked row by row, so renamed rows first take a temporary name no stored name can have (stored
    /// names are trimmed), then their own, all in the command's transaction.
    /// </summary>
    public static async Task SaveRenamedAsync<TRow>(
        OperationsDbContext db, IEnumerable<TRow> rows, Func<OperationsDbContext, CancellationToken, Task> save, CancellationToken cancellationToken)
        where TRow : class
    {
        db.ChangeTracker.DetectChanges();
        var renamed = rows.Select(row => db.Entry(row).Property<string>("Name")).Where(name => name.IsModified).ToList();
        if (renamed.Count > 1)
        {
            var names = renamed.Select(name => name.CurrentValue).ToList();
            for (var i = 0; i < renamed.Count; i++)
            {
                renamed[i].CurrentValue = $" {i}";
            }
            await save(db, cancellationToken).ConfigureAwait(false);
            for (var i = 0; i < renamed.Count; i++)
            {
                renamed[i].CurrentValue = names[i];
            }
        }
        await save(db, cancellationToken).ConfigureAwait(false);
    }

    public static Task LockCategoryAsync(DatabaseSession session, Guid category, long expectedVersion, CancellationToken cancellationToken) =>
        RowLocks.VersionAsync(session.Sql("SELECT version FROM operations_menu_categories WHERE id = $1 FOR UPDATE").With(category), expectedVersion, cancellationToken);

    public static Task LockItemAsync(DatabaseSession session, Guid item, long expectedVersion, CancellationToken cancellationToken) =>
        RowLocks.VersionAsync(session.Sql("SELECT version FROM operations_menu_items WHERE id = $1 FOR UPDATE").With(item), expectedVersion, cancellationToken);

    public static Task LockGroupAsync(DatabaseSession session, Guid group, long expectedVersion, CancellationToken cancellationToken) =>
        RowLocks.VersionAsync(session.Sql("SELECT version FROM operations_modifier_groups WHERE id = $1 FOR UPDATE").With(group), expectedVersion, cancellationToken);

    /// <summary>The item as stored, with its sizes and groups.</summary>
    public static async Task<MenuItemView> ItemAsync(DatabaseSession session, Guid item, CancellationToken cancellationToken)
    {
        var db = session.Db<OperationsDbContext>();
        var row = await db.Set<ItemRow>().AsNoTracking().SingleAsync(x => x.Id == item, cancellationToken).ConfigureAwait(false);
        var variants = await db.Set<VariantRow>().AsNoTracking().Where(x => x.ItemId == item).ToListAsync(cancellationToken).ConfigureAwait(false);
        var groups = await db.Set<ItemModifierGroupRow>().AsNoTracking().Where(x => x.ItemId == item).ToListAsync(cancellationToken).ConfigureAwait(false);
        return MenuViews.Of(row, variants, groups);
    }

    /// <summary>The group as stored, with its modifiers.</summary>
    public static async Task<ModifierGroupView> GroupAsync(DatabaseSession session, Guid group, CancellationToken cancellationToken)
    {
        var db = session.Db<OperationsDbContext>();
        var row = await db.Set<ModifierGroupRow>().AsNoTracking().SingleAsync(x => x.Id == group, cancellationToken).ConfigureAwait(false);
        var modifiers = await db.Set<ModifierRow>().AsNoTracking().Where(x => x.GroupId == group).ToListAsync(cancellationToken).ConfigureAwait(false);
        return MenuViews.Of(row, modifiers);
    }

}
