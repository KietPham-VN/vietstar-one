using Vietstar.Operations.Persistence;

namespace Vietstar.Operations;

/// <summary>Saving rows whose unique names a request may have swapped (menu sizes and modifiers, pack units).</summary>
internal static class Renames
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
}
