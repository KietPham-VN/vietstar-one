using NpgsqlTypes;
using Vietstar.Application;
using Vietstar.Database;
using Vietstar.Identity.Views;

namespace Vietstar.Identity.Access;

/// <summary>Display names for other modules' screens (ADR 0012), read in the caller's transaction.</summary>
internal sealed class StaffDirectory(DatabaseSession session) : IStaffDirectory
{
    public async ValueTask<IReadOnlyDictionary<Guid, string>> DisplayNamesAsync(IReadOnlyCollection<Guid> users, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(users);
        var names = new Dictionary<Guid, string>();
        if (users.Count == 0)
        {
            return names;
        }
        await using var command = session.Sql("SELECT id, display_name FROM identity_users WHERE id = ANY($1)").With(users.Distinct().ToArray());
        await using var reader = await command.ExecuteReaderAsync(cancellationToken).ConfigureAwait(false);
        while (await reader.ReadAsync(cancellationToken).ConfigureAwait(false))
        {
            names[reader.GetGuid(0)] = reader.GetString(1);
        }
        return names;
    }

    public async ValueTask<Guid[]> FindAsync(string? namePattern, CancellationToken cancellationToken)
    {
        await using var command = session.Sql(
            "SELECT coalesce(array_agg(id), '{}') FROM identity_users WHERE $1::text IS NULL OR lower(display_name) LIKE $1")
            .With(namePattern, NpgsqlDbType.Text);
        return (Guid[])(await command.ExecuteScalarAsync(cancellationToken).ConfigureAwait(false))!;
    }
}
