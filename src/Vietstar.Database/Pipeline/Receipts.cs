using System.Buffers.Binary;
using System.Security.Cryptography;
using System.Text;
using NpgsqlTypes;
using Vietstar.SharedKernel;

namespace Vietstar.Database.Pipeline;

/// <summary>
/// The idempotency scope: authenticated caller, command label and SHA-256 of the client key (the raw key is
/// never stored). Validation rules and the advisory-lock key are identical to the legacy implementation.
/// </summary>
public sealed record ReceiptScope
{
    public Guid CallerId { get; }
    public string Command { get; }
    public byte[] KeyHash { get; }

    private ReceiptScope(Guid callerId, string command, byte[] keyHash)
    {
        CallerId = callerId;
        Command = command;
        KeyHash = keyHash;
    }

    public static ReceiptScope Create(Guid callerId, string command, string key)
    {
        var validCommand = command.Length is >= 1 and <= 128
            && command.All(static c => char.IsAsciiLetterOrDigit(c) || c is '.' or '_' or ':' or '/' or '-');
        var validKey = key.Length is >= 1 and <= 256 && key.All(static c => c is > ' ' and <= '~');
        if (callerId == Guid.Empty || !validCommand || !validKey)
        {
            throw new VietstarException(ErrorCode.InvalidInput, "invalid idempotency scope");
        }
        return new ReceiptScope(callerId, command, SHA256.HashData(Encoding.ASCII.GetBytes(key)));
    }

    /// <summary>
    /// First eight bytes (big-endian) of SHA-256("vietstar-command-idempotency-v1\0" ‖ caller ‖ command ‖ 0 ‖ key_hash).
    /// A collision only delays an unrelated command; replay always compares the full scope.
    /// </summary>
    public long LockKey()
    {
        using var hash = IncrementalHash.CreateHash(HashAlgorithmName.SHA256);
        hash.AppendData("vietstar-command-idempotency-v1\0"u8);
        hash.AppendData(CallerId.ToByteArray(bigEndian: true));
        hash.AppendData(Encoding.ASCII.GetBytes(Command));
        hash.AppendData([0]);
        hash.AppendData(KeyHash);
        return BinaryPrimitives.ReadInt64BigEndian(hash.GetHashAndReset().AsSpan(0, 8));
    }
}

/// <summary>A receipt request: scope, request fingerprint and retention.</summary>
public sealed record Receipt(ReceiptScope Scope, byte[] Fingerprint, TimeSpan Retention)
{
    public static Receipt Create(Guid callerId, string command, string key, byte[] canonicalRequest, TimeSpan retention) =>
        new(ReceiptScope.Create(callerId, command, key), SHA256.HashData(canonicalRequest), retention);
}

/// <summary>Successful command receipts in the command's transaction (<c>command_idempotency</c>).</summary>
public static class ReceiptStore
{
    public const int MaxCleanupBatch = 1000;

    /// <summary>
    /// Serializes duplicates with a transaction advisory lock, then returns the stored response when a live
    /// receipt with the same fingerprint exists. A different fingerprint is a conflict.
    /// </summary>
    public static async Task<string?> AcquireAsync(DatabaseSession session, Receipt receipt, CancellationToken cancellationToken)
    {
        await LockAsync(session, receipt.Scope, cancellationToken).ConfigureAwait(false);
        await using var command = session.Sql(
            """
            SELECT fingerprint, response::text
            FROM command_idempotency
            WHERE caller_id = $1 AND command = $2 AND key_hash = $3
              AND expires_at > statement_timestamp()
            """);
        command.Parameters.AddWithValue(receipt.Scope.CallerId);
        command.Parameters.AddWithValue(receipt.Scope.Command);
        command.Parameters.AddWithValue(receipt.Scope.KeyHash);
        await using var reader = await command.ExecuteReaderAsync(cancellationToken).ConfigureAwait(false);
        if (!await reader.ReadAsync(cancellationToken).ConfigureAwait(false))
        {
            return null;
        }
        var stored = (byte[])reader[0];
        return stored.AsSpan().SequenceEqual(receipt.Fingerprint)
            ? reader.GetString(1)
            : throw new VietstarException(ErrorCode.Conflict, "the idempotency key was already used for different request inputs");
    }

    /// <summary>Persists the successful response; exactly one row must be written.</summary>
    public static async Task CompleteAsync(DatabaseSession session, Receipt receipt, string responseJson, CancellationToken cancellationToken)
    {
        var microseconds = receipt.Retention.Ticks / 10;
        if (microseconds <= 0)
        {
            throw new InvalidOperationException("idempotency retention must fit a positive PostgreSQL interval");
        }
        await LockAsync(session, receipt.Scope, cancellationToken).ConfigureAwait(false);
        await using var command = session.Sql(
            """
            INSERT INTO command_idempotency (
                caller_id, command, key_hash, fingerprint, response, completed_at, expires_at
            ) VALUES ($1, $2, $3, $4, $5, statement_timestamp(), statement_timestamp() + $6)
            ON CONFLICT (caller_id, command, key_hash) DO UPDATE
            SET fingerprint = EXCLUDED.fingerprint,
                response = EXCLUDED.response,
                completed_at = EXCLUDED.completed_at,
                expires_at = EXCLUDED.expires_at
            WHERE command_idempotency.expires_at <= EXCLUDED.completed_at
            """);
        command.Parameters.AddWithValue(receipt.Scope.CallerId);
        command.Parameters.AddWithValue(receipt.Scope.Command);
        command.Parameters.AddWithValue(receipt.Scope.KeyHash);
        command.Parameters.AddWithValue(receipt.Fingerprint);
        command.Parameters.AddWithValue(NpgsqlDbType.Jsonb, responseJson);
        command.Parameters.AddWithValue(new NpgsqlInterval(0, 0, microseconds));
        var rows = await command.ExecuteNonQueryAsync(cancellationToken).ConfigureAwait(false);
        if (rows != 1)
        {
            throw new InvalidOperationException("a live receipt already exists");
        }
    }

    /// <summary>Deletes at most one bounded batch of expired receipts, skipping rows locked by others.</summary>
    public static async Task<long> CleanupExpiredAsync(DatabaseSession session, int limit, CancellationToken cancellationToken)
    {
        if (limit is < 1 or > MaxCleanupBatch)
        {
            throw new ArgumentOutOfRangeException(nameof(limit), "cleanup batch must contain between one and 1000 receipts");
        }
        await using var command = session.Sql(
            """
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
        command.Parameters.AddWithValue((long)limit);
        return await command.ExecuteNonQueryAsync(cancellationToken).ConfigureAwait(false);
    }

    private static async Task LockAsync(DatabaseSession session, ReceiptScope scope, CancellationToken cancellationToken)
    {
        await using var command = session.Sql("SELECT pg_advisory_xact_lock($1)");
        command.Parameters.AddWithValue(scope.LockKey());
        await command.ExecuteNonQueryAsync(cancellationToken).ConfigureAwait(false);
    }
}
