using Npgsql;
using Vietstar.Database;
using Vietstar.SharedKernel;

namespace Vietstar.Operations;

/// <summary>
/// Row locks taken before a change (<c>FOR UPDATE</c>, docs/architecture/persistence.md): NOT_FOUND when the row does
/// not exist, CONCURRENCY_CONFLICT when the caller edited from another version.
/// </summary>
internal static class RowLocks
{
    /// <summary>Locks the row a <c>SELECT version … FOR UPDATE</c> finds and checks its version.</summary>
    public static async Task VersionAsync(NpgsqlCommand command, long expectedVersion, CancellationToken cancellationToken)
    {
        await using (command)
        {
            var version = await command.ExecuteScalarAsync(cancellationToken).ConfigureAwait(false) as long?
                ?? throw new VietstarException(ErrorCode.NotFound);
            if (version != expectedVersion)
            {
                throw new VietstarException(ErrorCode.ConcurrencyConflict);
            }
        }
    }

    /// <summary>Locks the row a <c>SELECT 1 … FOR UPDATE</c> finds.</summary>
    public static async Task ExistingAsync(NpgsqlCommand command, CancellationToken cancellationToken)
    {
        await using (command)
        {
            if (await command.ExecuteScalarAsync(cancellationToken).ConfigureAwait(false) is null)
            {
                throw new VietstarException(ErrorCode.NotFound);
            }
        }
    }

    /// <summary>Locks a modifier, which numbers its recipe versions and orders its sold-out marks.</summary>
    public static Task ModifierAsync(DatabaseSession session, Guid modifier, CancellationToken cancellationToken) =>
        ExistingAsync(session.Sql("SELECT 1 FROM operations_modifiers WHERE id = $1 FOR UPDATE").With(modifier), cancellationToken);

    /// <summary>Locks an ingredient and checks its version.</summary>
    public static Task IngredientAsync(DatabaseSession session, Guid ingredient, long expectedVersion, CancellationToken cancellationToken) =>
        VersionAsync(session.Sql("SELECT version FROM operations_ingredients WHERE id = $1 FOR UPDATE").With(ingredient), expectedVersion, cancellationToken);
}
