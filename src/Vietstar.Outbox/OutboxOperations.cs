using Npgsql;
using NpgsqlTypes;

namespace Vietstar.Outbox;

public sealed record QueueStatus(long Pending, long Processing, long Completed, long Dead, long Skipped);

/// <summary>Dead-letter diagnostics without payloads, which may contain business data.</summary>
public sealed record DeadLetter(
    Guid EventId, string AggregateType, Guid AggregateId, long AggregateVersion, string EventType, int SchemaVersion,
    int AttemptCount, int ReplayCount, string LastFailure, DateTimeOffset ProcessedAt);

/// <summary>What the shared registry's subscribers still have to deliver, and what they gave up on.</summary>
public sealed record OutboxBacklog(long Waiting, double OldestWaitingSeconds, long Dead);

/// <summary>What one retention batch removed.</summary>
public sealed record Purged(long Finished, long Unrouted);

/// <summary>Why an operator recovery command was refused.</summary>
public sealed class RecoveryRefusedException(string message) : Exception(message);

/// <summary>Operator views and recovery, registry management and retention (legacy store operations).</summary>
public static class OutboxOperations
{
    public const int MaxDeadLetterPage = 500;

    /// <summary>The largest receipt cleanup batch (legacy <c>MAX_CLEANUP_BATCH</c>).</summary>
    public const int MaxReceiptCleanupBatch = 1_000;

    /// <summary>Inspect counts without reading any event payloads or altering the queue.</summary>
    public static async Task<QueueStatus> StatusAsync(NpgsqlDataSource source, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(source);
        await using var command = source.CreateCommand("""
            SELECT count(*) FILTER (WHERE state = 'pending'),
                   count(*) FILTER (WHERE state = 'processing'),
                   count(*) FILTER (WHERE state = 'completed'),
                   count(*) FILTER (WHERE state = 'dead'),
                   count(*) FILTER (WHERE state = 'skipped')
            FROM outbox_events
            """);
        await using var reader = await command.ExecuteReaderAsync(ct).ConfigureAwait(false);
        await reader.ReadAsync(ct).ConfigureAwait(false);
        return new QueueStatus(reader.GetInt64(0), reader.GetInt64(1), reader.GetInt64(2), reader.GetInt64(3), reader.GetInt64(4));
    }

    /// <summary>
    /// The undelivered events and the age of the oldest one. Events no route of the shared registry covers are left
    /// out: nothing will ever deliver them, retention removes them, and they are no backlog.
    /// </summary>
    public static async Task<OutboxBacklog> BacklogAsync(NpgsqlDataSource source, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(source);
        await using var command = source.CreateCommand("""
            SELECT count(*) FILTER (WHERE e.state <> 'dead'),
                   coalesce(extract(epoch FROM clock_timestamp() - min(e.created_at) FILTER (WHERE e.state <> 'dead')), 0)::double precision,
                   count(*) FILTER (WHERE e.state = 'dead')
            FROM outbox_events e
            WHERE e.state IN ('pending', 'processing', 'dead')
              AND EXISTS (
                SELECT 1 FROM outbox_registry r,
                     unnest(r.event_types, r.schema_versions) AS route(event_type, schema_version)
                WHERE route.event_type = e.event_type AND route.schema_version = e.schema_version
              )
            """);
        await using var reader = await command.ExecuteReaderAsync(ct).ConfigureAwait(false);
        await reader.ReadAsync(ct).ConfigureAwait(false);
        return new OutboxBacklog(reader.GetInt64(0), reader.GetDouble(1), reader.GetInt64(2));
    }

    /// <summary>The oldest dead events first. Each one blocks its aggregate's later routed events.</summary>
    public static async Task<IReadOnlyList<DeadLetter>> DeadLettersAsync(NpgsqlDataSource source, int limit, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(source);
        await using var command = source.CreateCommand("""
            SELECT event_id, aggregate_type, aggregate_id, aggregate_version, event_type,
                   schema_version, attempt_count, replay_count, last_failure, processed_at
            FROM outbox_events WHERE state = 'dead'
            ORDER BY processed_at, event_id
            LIMIT $1
            """);
        command.Parameters.Add(new NpgsqlParameter<long> { TypedValue = Math.Clamp(limit, 1, MaxDeadLetterPage) });
        var rows = new List<DeadLetter>();
        await using var reader = await command.ExecuteReaderAsync(ct).ConfigureAwait(false);
        while (await reader.ReadAsync(ct).ConfigureAwait(false))
        {
            rows.Add(new DeadLetter(reader.GetGuid(0), reader.GetString(1), reader.GetGuid(2), reader.GetInt64(3), reader.GetString(4),
                reader.GetInt32(5), reader.GetInt32(6), reader.GetInt32(7), reader.GetString(8), reader.GetFieldValue<DateTimeOffset>(9)));
        }
        return rows;
    }

    /// <summary>
    /// Returns one dead event to the queue with a fresh attempt budget. Subscribers that already committed are
    /// skipped on the next delivery. Audited in the same transaction.
    /// </summary>
    public static Task ReplayDeadAsync(NpgsqlDataSource source, Guid eventId, string reason, CancellationToken ct) =>
        RecoverAsync(source, eventId, reason, """
            UPDATE outbox_events
            SET state = 'pending', attempt_count = 0, next_attempt_at = clock_timestamp(),
                processed_at = NULL, replay_count = replay_count + 1, recovery_reason = $2
            WHERE event_id = $1 AND state = 'dead'
            """, "outbox.event.replayed", ct);

    /// <summary>Gives up on one dead event: it becomes skipped and stops blocking its aggregate. Audited.</summary>
    public static Task SkipDeadAsync(NpgsqlDataSource source, Guid eventId, string reason, CancellationToken ct) =>
        RecoverAsync(source, eventId, reason, """
            UPDATE outbox_events
            SET state = 'skipped', processed_at = clock_timestamp(), recovery_reason = $2
            WHERE event_id = $1 AND state = 'dead'
            """, "outbox.event.skipped", ct);

    /// <summary>Registers the routes when no registry exists yet; never replaces one.</summary>
    public static async Task<Registration> RegisterAsync(NpgsqlDataSource source, Registry registry, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(source);
        await using (var insert = source.CreateCommand("""
            INSERT INTO outbox_registry (consumers, event_types, schema_versions)
            VALUES ($1, $2, $3) ON CONFLICT (singleton) DO NOTHING
            """))
        {
            OutboxStore.AddRegistry(insert, registry);
            if (await insert.ExecuteNonQueryAsync(ct).ConfigureAwait(false) == 1)
            {
                return new Registration(RegistrationOutcome.Registered, 1);
            }
        }
        await using var compare = source.CreateCommand("""
            SELECT generation, consumers = $1 AND event_types = $2 AND schema_versions = $3
            FROM outbox_registry
            """);
        OutboxStore.AddRegistry(compare, registry);
        await using var reader = await compare.ExecuteReaderAsync(ct).ConfigureAwait(false);
        await reader.ReadAsync(ct).ConfigureAwait(false);
        return new Registration(reader.GetBoolean(1) ? RegistrationOutcome.Matched : RegistrationOutcome.Mismatch, reader.GetInt64(0));
    }

    /// <summary>Makes this registry the shared one. Workers on the previous registry stop at once. Audited.</summary>
    public static async Task<long> AdoptAsync(NpgsqlDataSource source, Registry registry, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(source);
        await using var connection = await source.OpenConnectionAsync(ct).ConfigureAwait(false);
        await using var transaction = await connection.BeginTransactionAsync(ct).ConfigureAwait(false);
        long generation;
        await using (var upsert = new NpgsqlCommand("""
            INSERT INTO outbox_registry (consumers, event_types, schema_versions)
            VALUES ($1, $2, $3)
            ON CONFLICT (singleton) DO UPDATE
            SET consumers = EXCLUDED.consumers, event_types = EXCLUDED.event_types,
                schema_versions = EXCLUDED.schema_versions,
                generation = outbox_registry.generation + 1, updated_at = clock_timestamp()
            RETURNING generation
            """, connection, transaction))
        {
            OutboxStore.AddRegistry(upsert, registry);
            generation = (long)(await upsert.ExecuteScalarAsync(ct).ConfigureAwait(false))!;
        }
        await OperatorAuditAsync(connection, transaction, "outbox.registry.adopted", "outbox_registry", Guid.Empty, ct).ConfigureAwait(false);
        await transaction.CommitAsync(CancellationToken.None).ConfigureAwait(false);
        return generation;
    }

    /// <summary>
    /// Removes one bounded batch older than the retention: completed and skipped events with their inbox
    /// receipts, and never-attempted events no route of the shared registry covers. Pending, processing and
    /// dead events of routed types are kept: they still carry ordering and deduplication.
    /// </summary>
    public static async Task<Purged> PurgeAsync(NpgsqlDataSource source, TimeSpan retention, int limit, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(source);
        await using var command = source.CreateCommand("""
            WITH victims AS (
                SELECT e.event_id, e.state FROM outbox_events e
                WHERE (
                    e.state IN ('completed', 'skipped')
                    AND e.processed_at < clock_timestamp() - $1::bigint * INTERVAL '1 millisecond'
                ) OR (
                    e.state = 'pending' AND e.attempt_count = 0
                    AND e.created_at < clock_timestamp() - $1::bigint * INTERVAL '1 millisecond'
                    AND NOT EXISTS (
                        SELECT 1 FROM outbox_registry r,
                             unnest(r.event_types, r.schema_versions) AS route(event_type, schema_version)
                        WHERE route.event_type = e.event_type AND route.schema_version = e.schema_version
                    )
                )
                ORDER BY e.event_id
                LIMIT $2
                FOR UPDATE OF e SKIP LOCKED
             ), receipts AS (
                DELETE FROM consumer_inbox i USING victims v WHERE i.event_id = v.event_id
             ), removed AS (
                DELETE FROM outbox_events e USING victims v WHERE e.event_id = v.event_id
                RETURNING v.state
             )
             SELECT count(*) FILTER (WHERE state <> 'pending'), count(*) FILTER (WHERE state = 'pending')
             FROM removed
            """);
        var ms = retention.TotalMilliseconds >= long.MaxValue ? long.MaxValue : (long)retention.TotalMilliseconds;
        command.Parameters.Add(new NpgsqlParameter<long> { TypedValue = ms });
        command.Parameters.Add(new NpgsqlParameter<long> { TypedValue = Math.Max(1, limit) });
        await using var reader = await command.ExecuteReaderAsync(ct).ConfigureAwait(false);
        await reader.ReadAsync(ct).ConfigureAwait(false);
        return new Purged(reader.GetInt64(0), reader.GetInt64(1));
    }

    /// <summary>Deletes one bounded batch of expired command receipts.</summary>
    public static async Task<long> CleanupExpiredReceiptsAsync(NpgsqlDataSource source, int limit, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(source);
        ArgumentOutOfRangeException.ThrowIfLessThan(limit, 1);
        ArgumentOutOfRangeException.ThrowIfGreaterThan(limit, MaxReceiptCleanupBatch);
        await using var command = source.CreateCommand("""
            WITH expired AS (
                SELECT caller_id, command, key_hash
                FROM command_idempotency
                WHERE expires_at <= statement_timestamp()
                ORDER BY expires_at, caller_id, command, key_hash
                LIMIT $1
                FOR UPDATE SKIP LOCKED
             )
             DELETE FROM command_idempotency AS receipt USING expired
             WHERE (receipt.caller_id, receipt.command, receipt.key_hash)
                 = (expired.caller_id, expired.command, expired.key_hash)
            """);
        command.Parameters.Add(new NpgsqlParameter<long> { TypedValue = limit });
        return await command.ExecuteNonQueryAsync(ct).ConfigureAwait(false);
    }

    private static async Task RecoverAsync(NpgsqlDataSource source, Guid eventId, string reason, string statement, string action, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(source);
        reason = (reason ?? string.Empty).Trim();
        var length = reason.EnumerateRunes().Count();
        if (length is < 1 or > 500)
        {
            throw new RecoveryRefusedException("a reason of 1 to 500 characters is required");
        }
        await using var connection = await source.OpenConnectionAsync(ct).ConfigureAwait(false);
        await using var transaction = await connection.BeginTransactionAsync(ct).ConfigureAwait(false);
        await using (var update = new NpgsqlCommand(statement, connection, transaction))
        {
            update.Parameters.Add(new NpgsqlParameter<Guid> { TypedValue = eventId });
            update.Parameters.Add(new NpgsqlParameter<string> { TypedValue = reason });
            if (await update.ExecuteNonQueryAsync(ct).ConfigureAwait(false) != 1)
            {
                await transaction.RollbackAsync(CancellationToken.None).ConfigureAwait(false);
                throw new RecoveryRefusedException("no dead event has that ID");
            }
        }
        await OperatorAuditAsync(connection, transaction, action, "outbox_event", eventId, ct).ConfigureAwait(false);
        await transaction.CommitAsync(CancellationToken.None).ConfigureAwait(false);
    }

    /// <summary>Operator commands run with database credentials and no application principal: no actor.</summary>
    private static async Task OperatorAuditAsync(NpgsqlConnection connection, NpgsqlTransaction transaction, string action, string resourceType, Guid resourceId, CancellationToken ct)
    {
        var request = Guid.CreateVersion7();
        await using var command = new NpgsqlCommand("""
            INSERT INTO audit_records (id, request_id, correlation_id, causation_id, actor_id, action, resource_type, resource_id, occurred_at)
            VALUES ($1, $2, $2, NULL, NULL, $3, $4, $5, $6)
            """, connection, transaction);
        command.Parameters.Add(new NpgsqlParameter<Guid> { TypedValue = Guid.CreateVersion7() });
        command.Parameters.Add(new NpgsqlParameter<Guid> { TypedValue = request });
        command.Parameters.Add(new NpgsqlParameter<string> { TypedValue = action });
        command.Parameters.Add(new NpgsqlParameter<string> { TypedValue = resourceType });
        command.Parameters.Add(new NpgsqlParameter<Guid> { TypedValue = resourceId });
        command.Parameters.Add(new NpgsqlParameter<DateTimeOffset> { TypedValue = DateTimeOffset.UtcNow, NpgsqlDbType = NpgsqlDbType.TimestampTz });
        await command.ExecuteNonQueryAsync(ct).ConfigureAwait(false);
    }
}
