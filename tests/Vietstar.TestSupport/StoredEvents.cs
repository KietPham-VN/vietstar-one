using Npgsql;

namespace Vietstar.TestSupport;

/// <summary>
/// The outbox events of one aggregate as the database keeps them, for <see cref="Snapshot"/>. Each line starts with the
/// aggregate's identifier, so a payload that names another one differs from the approved text.
/// </summary>
public static class StoredEvents
{
    public static async Task<string> ReadAsync(string connectionString, Guid aggregate, CancellationToken cancellationToken)
    {
        await using var connection = new NpgsqlConnection(connectionString);
        await connection.OpenAsync(cancellationToken).ConfigureAwait(false);
        await using var command = new NpgsqlCommand(
            """
            SELECT string_agg(concat_ws(' ', aggregate_type, aggregate_id, aggregate_version, event_type, 'v' || schema_version, payload::text),
                              E'\n' ORDER BY aggregate_version, event_type COLLATE "C")
            FROM outbox_events WHERE aggregate_id = $1
            """, connection);
        command.Parameters.AddWithValue(aggregate);
        return Snapshot.Normalize((string)(await command.ExecuteScalarAsync(cancellationToken).ConfigureAwait(false))!);
    }
}
