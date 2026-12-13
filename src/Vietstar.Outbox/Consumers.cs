using System.Data.Common;
using Npgsql;

namespace Vietstar.Outbox;

/// <summary>A stable consumer identity bound to one event type and schema version. Deployments share it.</summary>
public sealed record OutboxSubscription(string Consumer, string EventType, int SchemaVersion);

/// <summary>An event claimed for one consumer, with the lease that fences its delivery.</summary>
public sealed record ClaimedEvent(
    Guid EventId,
    Guid AggregateId,
    string AggregateType,
    long AggregateVersion,
    string EventType,
    int SchemaVersion,
    string Payload,
    Guid CorrelationId,
    Guid? CausationId,
    DateTimeOffset CreatedAt,
    int AttemptCount);

/// <summary>
/// A subscriber. Database effects go through the supplied <see cref="DeliveryTransaction"/>, which commits with
/// the inbox receipt under the lease fence. External effects (for example the Keycloak Admin API) must be
/// idempotent: the delivery may be retried after they happened if the transaction does not commit.
/// </summary>
public interface IOutboxConsumer
{
    OutboxSubscription Subscription { get; }

    /// <summary>
    /// Handles one event. Throw <see cref="RetryableConsumerException"/> to retry with backoff,
    /// <see cref="PermanentConsumerException"/> to dead-letter; any other exception is retried.
    /// </summary>
    Task HandleAsync(ClaimedEvent claimed, DeliveryTransaction transaction, CancellationToken cancellationToken);
}

public sealed class RetryableConsumerException(string reason, Exception? inner = null) : Exception(reason, inner);

public sealed class PermanentConsumerException(string reason, Exception? inner = null) : Exception(reason, inner);

/// <summary>
/// The restricted transaction a consumer receives: single parameterized statements only, and never the
/// underlying command, connection or transaction (which would let a consumer commit outside the lease fence).
/// Statements that would end the transaction, manage savepoints or change session state are refused, and the
/// delivery is then dead-lettered as a misuse instead of retried (legacy <c>DeliveryTx</c>). Parameters are
/// positional (<c>$1</c>, <c>$2</c>, …) in the order given; null becomes SQL NULL.
/// </summary>
public sealed class DeliveryTransaction
{
    private static readonly string[] Refused =
    [
        "ABORT", "BEGIN", "CHECKPOINT", "CLOSE", "COMMIT", "COPY", "DEALLOCATE", "DECLARE", "DISCARD", "END",
        "EXECUTE", "FETCH", "LISTEN", "LOAD", "MOVE", "PREPARE", "RELEASE", "RESET", "ROLLBACK", "SAVEPOINT",
        "SET", "START", "UNLISTEN", "VACUUM",
    ];

    private readonly NpgsqlConnection _connection;
    private readonly NpgsqlTransaction _transaction;

    internal DeliveryTransaction(NpgsqlConnection connection, NpgsqlTransaction transaction)
    {
        _connection = connection;
        _transaction = transaction;
    }

    /// <summary>Set when the consumer tried a refused statement.</summary>
    internal bool Misused { get; private set; }

    /// <summary>Runs one statement and returns the number of rows it affected.</summary>
    public async Task<int> ExecuteAsync(string sql, CancellationToken cancellationToken, params object?[] parameters)
    {
        await using var command = Command(sql, parameters);
        return await command.ExecuteNonQueryAsync(cancellationToken).ConfigureAwait(false);
    }

    /// <summary>Runs one statement and returns the first column of the first row, or default when there is none.</summary>
    public async Task<T?> ScalarAsync<T>(string sql, CancellationToken cancellationToken, params object?[] parameters)
    {
        await using var command = Command(sql, parameters);
        var value = await command.ExecuteScalarAsync(cancellationToken).ConfigureAwait(false);
        return value is null or DBNull ? default : (T)value;
    }

    /// <summary>Runs one statement and maps every row; the reader is closed before this returns.</summary>
    public async Task<IReadOnlyList<T>> QueryAsync<T>(string sql, Func<DbDataReader, T> map, CancellationToken cancellationToken, params object?[] parameters)
    {
        ArgumentNullException.ThrowIfNull(map);
        await using var command = Command(sql, parameters);
        await using var reader = await command.ExecuteReaderAsync(cancellationToken).ConfigureAwait(false);
        var rows = new List<T>();
        while (await reader.ReadAsync(cancellationToken).ConfigureAwait(false))
        {
            rows.Add(map(reader));
        }
        return rows;
    }

    private NpgsqlCommand Command(string sql, object?[]? parameters)
    {
        if (!Allowed(sql))
        {
            Misused = true;
            throw new InvalidOperationException("transaction and session control are not allowed in an outbox consumer");
        }
        var command = new NpgsqlCommand(sql, _connection, _transaction);
        foreach (var value in parameters ?? [])
        {
            command.Parameters.Add(new NpgsqlParameter { Value = value ?? DBNull.Value });
        }
        return command;
    }

    /// <summary>
    /// True when the statement's leading keyword (after whitespace, parentheses, semicolons and comments) is
    /// not transaction or session control. Stricter than the legacy guard in one respect: any further
    /// <c>;</c> is refused too, because Npgsql may split unparameterized text into a batch.
    /// </summary>
    internal static bool Allowed(string? sql)
    {
        if (sql is null || LeadingKeyword(sql, out var offset) is not { } keyword)
        {
            return false;
        }
        return !Refused.Contains(keyword, StringComparer.OrdinalIgnoreCase) && !sql.AsSpan(offset).Contains(';');
    }

    private static string? LeadingKeyword(string sql, out int offset)
    {
        offset = 0;
        var rest = sql.AsSpan();
        while (true)
        {
            rest = rest.TrimStart(" \t\r\n\f\v(;");
            if (rest.StartsWith("--", StringComparison.Ordinal))
            {
                var newline = rest.IndexOf('\n');
                rest = newline < 0 ? [] : rest[(newline + 1)..];
            }
            else if (rest.StartsWith("/*", StringComparison.Ordinal))
            {
                if (SkipBlockComment(rest) is not { } after)
                {
                    return null;
                }
                rest = rest[after..];
            }
            else
            {
                break;
            }
        }
        var end = 0;
        while (end < rest.Length && char.IsAsciiLetter(rest[end]))
        {
            end++;
        }
        offset = sql.Length - rest.Length;
        return end > 0 ? rest[..end].ToString() : null;
    }

    /// <summary>PostgreSQL block comments nest. Returns the index after the outermost comment, or null when unterminated.</summary>
    private static int? SkipBlockComment(ReadOnlySpan<char> sql)
    {
        var depth = 0;
        var index = 0;
        while (index + 1 < sql.Length)
        {
            if (sql[index] == '/' && sql[index + 1] == '*')
            {
                depth++;
                index += 2;
            }
            else if (sql[index] == '*' && sql[index + 1] == '/')
            {
                depth--;
                index += 2;
                if (depth == 0)
                {
                    return index;
                }
            }
            else
            {
                index++;
            }
        }
        return null;
    }
}
