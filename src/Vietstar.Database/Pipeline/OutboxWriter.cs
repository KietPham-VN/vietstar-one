using NpgsqlTypes;
using Vietstar.Application;

namespace Vietstar.Database.Pipeline;

/// <summary>Writes a command's recorded events to <c>outbox_events</c> in the command transaction.</summary>
public static class OutboxWriter
{
    public static async Task WriteAsync(DatabaseSession session, IReadOnlyList<PendingEvent> events, CancellationToken cancellationToken)
    {
        foreach (var pending in events)
        {
            var metadata = pending.Metadata;
            await using var command = session.Sql(
                """
                INSERT INTO outbox_events (
                    event_id, aggregate_id, aggregate_type, aggregate_version, event_type,
                    schema_version, payload, correlation_id, causation_id, created_at
                ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
                """);
            command.Parameters.AddWithValue(metadata.EventId.Value);
            command.Parameters.AddWithValue(metadata.AggregateId.Value);
            command.Parameters.AddWithValue(metadata.AggregateType);
            command.Parameters.AddWithValue(metadata.AggregateVersion.Value);
            command.Parameters.AddWithValue(metadata.EventType);
            command.Parameters.AddWithValue((int)metadata.SchemaVersion);
            command.Parameters.AddWithValue(NpgsqlDbType.Jsonb, pending.Payload.ToJsonString());
            command.Parameters.AddWithValue(metadata.CorrelationId.Value);
            command.Parameters.AddWithValue((object?)metadata.CausationId?.Value ?? DBNull.Value);
            command.Parameters.AddWithValue(metadata.CreatedAt);
            await command.ExecuteNonQueryAsync(cancellationToken).ConfigureAwait(false);
        }
    }
}
