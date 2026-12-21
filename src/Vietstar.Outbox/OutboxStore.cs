using Npgsql;
using NpgsqlTypes;

namespace Vietstar.Outbox;

/// <summary>A claimed event with the lease that fences it.</summary>
internal sealed record Claim(ClaimedEvent Event, Guid LeaseOwner, Guid LeaseToken);

/// <summary>
/// Every SQL statement of the delivery protocol, verbatim from the legacy store (architecture exception E5:
/// claim and delivery need SKIP LOCKED, writable CTEs and lease fencing). Every statement that moves an event
/// or commits a delivery requires this worker's registry to be the shared one.
/// </summary>
internal static class OutboxStore
{
    private static string RegistryInForce(int consumers, int events, int versions) =>
        $" AND EXISTS (SELECT 1 FROM outbox_registry r WHERE r.consumers = ${consumers}::text[] AND r.event_types = ${events}::text[] AND r.schema_versions = ${versions}::integer[])";

    public static async Task<(long Completed, long Dead)> ReapExhaustedAsync(NpgsqlDataSource source, Routes routes, long limit, int attemptLimit, CancellationToken ct)
    {
        // Almost every poll finds nothing exhausted: one statement without a transaction says so. Only when it
        // finds a candidate does the locking transaction below open; that transaction selects again under its
        // locks, so the probe decides nothing but whether to look.
        await using (var probe = source.CreateCommand("""
            SELECT EXISTS (
                SELECT 1 FROM outbox_events e
                WHERE (
                    (e.state = 'processing' AND e.lease_expires_at <= statement_timestamp())
                    OR (e.state = 'pending' AND e.next_attempt_at <= statement_timestamp())
                ) AND e.attempt_count >= $3
                  AND EXISTS (
                     SELECT 1 FROM unnest($1::text[], $2::integer[]) AS route(event_type, schema_version)
                     WHERE route.event_type = e.event_type AND route.schema_version = e.schema_version
                  )
            )
            """))
        {
            probe.Parameters.Add(Texts(routes.EventTypes));
            probe.Parameters.Add(Ints(routes.SchemaVersions));
            probe.Parameters.Add(new NpgsqlParameter<int> { TypedValue = attemptLimit });
            if (await probe.ExecuteScalarAsync(ct).ConfigureAwait(false) is not true)
            {
                return (0, 0);
            }
        }
        await using var connection = await source.OpenConnectionAsync(ct).ConfigureAwait(false);
        await using var transaction = await connection.BeginTransactionAsync(ct).ConfigureAwait(false);
        var exhausted = new List<Guid>();
        await using (var select = new NpgsqlCommand("""
            SELECT event_id FROM outbox_events e
            WHERE (
                (e.state = 'processing' AND e.lease_expires_at <= statement_timestamp())
                OR (e.state = 'pending' AND e.next_attempt_at <= statement_timestamp())
            ) AND e.attempt_count >= $4
              AND EXISTS (
                 SELECT 1 FROM unnest($1::text[], $2::integer[]) AS route(event_type, schema_version)
                 WHERE route.event_type = e.event_type AND route.schema_version = e.schema_version
              )
            """ + RegistryInForce(5, 6, 7) + """
             ORDER BY e.next_attempt_at, e.event_id
             LIMIT $3
             FOR NO KEY UPDATE OF e SKIP LOCKED
            """, connection, transaction))
        {
            select.Parameters.Add(Texts(routes.EventTypes));
            select.Parameters.Add(Ints(routes.SchemaVersions));
            select.Parameters.Add(new NpgsqlParameter<long> { TypedValue = limit });
            select.Parameters.Add(new NpgsqlParameter<int> { TypedValue = attemptLimit });
            AddRegistry(select, routes.Registry);
            await using var reader = await select.ExecuteReaderAsync(ct).ConfigureAwait(false);
            while (await reader.ReadAsync(ct).ConfigureAwait(false))
            {
                exhausted.Add(reader.GetGuid(0));
            }
        }
        if (exhausted.Count == 0)
        {
            await transaction.CommitAsync(CancellationToken.None).ConfigureAwait(false);
            return (0, 0);
        }
        // A fresh snapshot after locking, so a final subscriber commit just before lease expiry is visible.
        await using var resolve = new NpgsqlCommand("""
            WITH resolution AS (
                SELECT e.event_id, NOT EXISTS (
                    SELECT 1 FROM unnest($2::text[], $3::integer[], $4::text[])
                      AS route(event_type, schema_version, consumer_name)
                    WHERE route.event_type = e.event_type AND route.schema_version = e.schema_version
                      AND NOT EXISTS (
                        SELECT 1 FROM consumer_inbox i
                        WHERE i.event_id = e.event_id AND i.consumer_name = route.consumer_name
                      )
                ) AS complete
                FROM outbox_events e WHERE e.event_id = ANY($1::uuid[])
             ), reconciled AS (
                UPDATE outbox_events e
                SET state = CASE WHEN resolution.complete THEN 'completed' ELSE 'dead' END,
                    processed_at = clock_timestamp(),
                    last_failure = CASE
                        WHEN resolution.complete THEN NULL
                        WHEN e.state = 'processing' THEN 'lease_expired'
                        ELSE COALESCE(e.last_failure, 'lease_expired')
                    END,
                    lease_owner = NULL, lease_token = NULL, lease_expires_at = NULL
                FROM resolution WHERE e.event_id = resolution.event_id
                RETURNING e.state
             )
             SELECT count(*) FILTER (WHERE state = 'completed') AS completed,
                    count(*) FILTER (WHERE state = 'dead') AS dead
             FROM reconciled
            """, connection, transaction);
        resolve.Parameters.Add(new NpgsqlParameter<Guid[]> { TypedValue = [.. exhausted], NpgsqlDbType = NpgsqlDbType.Array | NpgsqlDbType.Uuid });
        resolve.Parameters.Add(Texts(routes.EventTypes));
        resolve.Parameters.Add(Ints(routes.SchemaVersions));
        resolve.Parameters.Add(Texts(routes.Consumers));
        (long, long) result;
        await using (var reader = await resolve.ExecuteReaderAsync(ct).ConfigureAwait(false))
        {
            await reader.ReadAsync(ct).ConfigureAwait(false);
            result = (reader.GetInt64(0), reader.GetInt64(1));
        }
        await transaction.CommitAsync(CancellationToken.None).ConfigureAwait(false);
        return result;
    }

    public static async Task<List<Claim>> ClaimAsync(NpgsqlDataSource source, Routes routes, Guid workerId, long limit, int attemptLimit, long leaseMs, CancellationToken ct)
    {
        await using var command = source.CreateCommand("""
            WITH candidates AS (
                SELECT e.event_id
                FROM outbox_events e
                WHERE (
                    (e.state = 'pending' AND e.next_attempt_at <= statement_timestamp())
                    OR (e.state = 'processing' AND e.lease_expires_at <= statement_timestamp())
                ) AND e.attempt_count < $4
                  AND EXISTS (
                     SELECT 1 FROM unnest($1::text[], $2::integer[]) AS route(event_type, schema_version)
                     WHERE route.event_type = e.event_type AND route.schema_version = e.schema_version
                  )
                  AND NOT EXISTS (
                     SELECT 1 FROM outbox_events older
                     WHERE older.aggregate_type = e.aggregate_type
                       AND older.aggregate_id = e.aggregate_id
                       AND older.state NOT IN ('completed', 'skipped')
                       AND (older.aggregate_version, older.event_id) < (e.aggregate_version, e.event_id)
                       AND EXISTS (
                          SELECT 1 FROM unnest($1::text[], $2::integer[]) AS route(event_type, schema_version)
                          WHERE route.event_type = older.event_type
                            AND route.schema_version = older.schema_version
                       )
                  )
            """ + RegistryInForce(8, 9, 10) + """
                ORDER BY e.next_attempt_at, e.event_id
                LIMIT $3
                FOR NO KEY UPDATE OF e SKIP LOCKED
             )
             UPDATE outbox_events e
             SET state = 'processing', attempt_count = e.attempt_count + 1, lease_owner = $5,
                 lease_token = $6, lease_expires_at = clock_timestamp() + $7::bigint * INTERVAL '1 millisecond'
             FROM candidates
             WHERE e.event_id = candidates.event_id
             RETURNING e.event_id, e.aggregate_id, e.aggregate_type, e.aggregate_version, e.event_type,
                       e.schema_version, e.payload::text, e.correlation_id, e.causation_id, e.created_at,
                       e.attempt_count, e.lease_owner, e.lease_token
            """);
        command.Parameters.Add(Texts(routes.EventTypes));
        command.Parameters.Add(Ints(routes.SchemaVersions));
        command.Parameters.Add(new NpgsqlParameter<long> { TypedValue = limit });
        command.Parameters.Add(new NpgsqlParameter<int> { TypedValue = attemptLimit });
        command.Parameters.Add(new NpgsqlParameter<Guid> { TypedValue = workerId });
        command.Parameters.Add(new NpgsqlParameter<Guid> { TypedValue = Guid.CreateVersion7() });
        command.Parameters.Add(new NpgsqlParameter<long> { TypedValue = leaseMs });
        AddRegistry(command, routes.Registry);
        var claims = new List<Claim>();
        await using var reader = await command.ExecuteReaderAsync(ct).ConfigureAwait(false);
        while (await reader.ReadAsync(ct).ConfigureAwait(false))
        {
            claims.Add(new Claim(
                new ClaimedEvent(reader.GetGuid(0), reader.GetGuid(1), reader.GetString(2), reader.GetInt64(3), reader.GetString(4),
                    reader.GetInt32(5), reader.GetString(6), reader.GetGuid(7), reader.IsDBNull(8) ? null : reader.GetGuid(8),
                    reader.GetFieldValue<DateTimeOffset>(9), reader.GetInt32(10)),
                reader.GetGuid(11), reader.GetGuid(12)));
        }
        return claims;
    }

    /// <summary>Bounds every statement, lock wait and idle time of the delivery transaction by the remaining lease.</summary>
    public static async Task LimitDeliveryAsync(NpgsqlConnection connection, NpgsqlTransaction transaction, TimeSpan remaining, CancellationToken ct)
    {
        var limit = $"{Math.Max(1, (long)remaining.TotalMilliseconds)}ms";
        await using var command = new NpgsqlCommand("""
            SELECT set_config('statement_timeout', $1, true),
                   set_config('lock_timeout', $1, true),
                   set_config('idle_in_transaction_session_timeout', $1, true)
            """, connection, transaction);
        command.Parameters.Add(new NpgsqlParameter<string> { TypedValue = limit });
        await command.ExecuteNonQueryAsync(ct).ConfigureAwait(false);
    }

    /// <summary>Undoes session state a consumer may have changed through SQL functions, before the fence.</summary>
    public static async Task ResetSessionAsync(NpgsqlConnection connection, NpgsqlTransaction transaction, CancellationToken ct)
    {
        await using var batch = new NpgsqlBatch(connection, transaction)
        {
            BatchCommands = { new NpgsqlBatchCommand("RESET ALL"), new NpgsqlBatchCommand("SELECT pg_advisory_unlock_all()") },
        };
        await batch.ExecuteNonQueryAsync(ct).ConfigureAwait(false);
    }

    /// <summary>The delivery transaction's id when this subscriber still has to run (inbox receipt inserted).</summary>
    public static async Task<string?> BeginDeliveryAsync(NpgsqlConnection connection, NpgsqlTransaction transaction, Claim claim, string consumer, CancellationToken ct)
    {
        await using var command = new NpgsqlCommand("""
            INSERT INTO consumer_inbox (event_id, consumer_name)
            SELECT event_id, $4 FROM outbox_events
            WHERE event_id = $1 AND state = 'processing' AND lease_owner = $2 AND lease_token = $3
              AND lease_expires_at > clock_timestamp()
            ON CONFLICT (consumer_name, event_id) DO NOTHING
            RETURNING pg_current_xact_id()::text
            """, connection, transaction);
        AddLease(command, claim);
        command.Parameters.Add(new NpgsqlParameter<string> { TypedValue = consumer });
        return (string?)await command.ExecuteScalarAsync(ct).ConfigureAwait(false);
    }

    /// <summary>Detects a delivery transaction ended inside the handler, which would commit outside the fence.</summary>
    public static async Task<bool> SameTransactionAsync(NpgsqlConnection connection, NpgsqlTransaction transaction, string transactionId, CancellationToken ct)
    {
        await using var command = new NpgsqlCommand("SELECT pg_current_xact_id_if_assigned()::text", connection, transaction);
        return await command.ExecuteScalarAsync(ct).ConfigureAwait(false) is string current
            && string.Equals(current, transactionId, StringComparison.Ordinal);
    }

    /// <summary>Fence at commit time, holding the outbox lock only for the final check and commit.</summary>
    public static async Task<bool> FenceDeliveryAsync(NpgsqlConnection connection, NpgsqlTransaction transaction, Claim claim, Routes routes, CancellationToken ct)
    {
        await using var command = new NpgsqlCommand("""
            SELECT event_id FROM outbox_events
            WHERE event_id = $1 AND state = 'processing' AND lease_owner = $2 AND lease_token = $3
              AND lease_expires_at > clock_timestamp()
            """ + RegistryInForce(4, 5, 6) + " FOR NO KEY UPDATE", connection, transaction);
        AddLease(command, claim);
        AddRegistry(command, routes.Registry);
        return await command.ExecuteScalarAsync(ct).ConfigureAwait(false) is Guid;
    }

    public static async Task<bool> FinishAsync(NpgsqlDataSource source, Claim claim, Routes routes, string state, string? failure, long retryDelayMs, CancellationToken ct)
    {
        await using var command = source.CreateCommand("""
            UPDATE outbox_events
            SET state = $4, last_failure = $5,
                processed_at = CASE WHEN $4 IN ('completed', 'dead') THEN clock_timestamp() END,
                next_attempt_at = CASE WHEN $4 = 'pending'
                    THEN clock_timestamp() + $6::bigint * INTERVAL '1 millisecond' ELSE next_attempt_at END,
                lease_owner = NULL, lease_token = NULL, lease_expires_at = NULL
            WHERE event_id = $1 AND state = 'processing' AND lease_owner = $2 AND lease_token = $3
              AND lease_expires_at > clock_timestamp()
            """ + RegistryInForce(7, 8, 9));
        AddLease(command, claim);
        command.Parameters.Add(new NpgsqlParameter<string> { TypedValue = state });
        command.Parameters.Add(new NpgsqlParameter { Value = (object?)failure ?? DBNull.Value, NpgsqlDbType = NpgsqlDbType.Text });
        command.Parameters.Add(new NpgsqlParameter<long> { TypedValue = retryDelayMs });
        AddRegistry(command, routes.Registry);
        return await command.ExecuteNonQueryAsync(ct).ConfigureAwait(false) == 1;
    }

    private static void AddLease(NpgsqlCommand command, Claim claim)
    {
        command.Parameters.Add(new NpgsqlParameter<Guid> { TypedValue = claim.Event.EventId });
        command.Parameters.Add(new NpgsqlParameter<Guid> { TypedValue = claim.LeaseOwner });
        command.Parameters.Add(new NpgsqlParameter<Guid> { TypedValue = claim.LeaseToken });
    }

    internal static void AddRegistry(NpgsqlCommand command, Registry registry)
    {
        command.Parameters.Add(Texts(registry.Consumers));
        command.Parameters.Add(Texts(registry.EventTypes));
        command.Parameters.Add(Ints(registry.SchemaVersions));
    }

    internal static NpgsqlParameter Texts(IReadOnlyList<string> values) =>
        new NpgsqlParameter<string[]> { TypedValue = [.. values], NpgsqlDbType = NpgsqlDbType.Array | NpgsqlDbType.Text };

    internal static NpgsqlParameter Ints(IReadOnlyList<int> values) =>
        new NpgsqlParameter<int[]> { TypedValue = [.. values], NpgsqlDbType = NpgsqlDbType.Array | NpgsqlDbType.Integer };
}
