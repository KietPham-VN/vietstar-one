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
/// The restricted transaction a consumer receives: single parameterized statements only. Statements that
/// would end the transaction, manage savepoints or change session state are refused, and the delivery is then
/// dead-lettered as a misuse instead of retried (legacy <c>DeliveryTx</c>).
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
    public bool Misused { get; private set; }

    /// <summary>A command enlisted in the delivery transaction. Add parameters positionally (<c>$1</c>, <c>$2</c>).</summary>
    public NpgsqlCommand Sql(string sql)
    {
        ArgumentNullException.ThrowIfNull(sql);
        var keyword = FirstKeyword(sql);
        if (sql.Contains(';', StringComparison.Ordinal) || Refused.Contains(keyword, StringComparer.OrdinalIgnoreCase))
        {
            Misused = true;
            throw new InvalidOperationException("statement refused inside an outbox delivery");
        }
        return new NpgsqlCommand(sql, _connection, _transaction);
    }

    private static string FirstKeyword(string sql)
    {
        var span = sql.AsSpan().TrimStart();
        var end = 0;
        while (end < span.Length && char.IsAsciiLetter(span[end]))
        {
            end++;
        }
        return span[..end].ToString();
    }
}
