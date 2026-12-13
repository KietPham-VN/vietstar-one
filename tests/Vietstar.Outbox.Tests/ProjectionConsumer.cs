using System.Text.Json.Nodes;

namespace Vietstar.Outbox.Tests;

/// <summary>How a <see cref="ProjectionConsumer"/> misbehaves after its projection write (legacy <c>Fault</c>).</summary>
public abstract record Fault
{
    private Fault() { }

    public static readonly Fault None = new NoFault();

    /// <summary>Fails retryably on the first delivery only.</summary>
    public static Fault FailOnce() => new FailOnceFault(new FirstTime());

    /// <summary>Fails permanently on the first delivery only.</summary>
    public static Fault RejectOnce() => new RejectOnceFault(new FirstTime());

    /// <summary>API misuse: tries to commit the delivery transaction itself, ignores the refusal and reports success.</summary>
    public static readonly Fault CommitsItself = new CommitsItselfFault();

    /// <summary>A statement that outlives the claim's lease. It ignores the lease token, so only the database can stop it.</summary>
    public static readonly Fault Stalls = new StallsFault();

    /// <summary>Signals <paramref name="entered"/>, then waits for <paramref name="release"/> (bounded by the lease, like the legacy timeout).</summary>
    public static Fault Pause(SemaphoreSlim entered, SemaphoreSlim release) => new PauseFault(entered, release);

    /// <summary>Throws an exception that is neither consumer exception (.NET only: retried).</summary>
    public static readonly Fault ThrowsUnexpected = new ThrowsUnexpectedFault();

    /// <summary>
    /// .NET-only misuse: commits the delivery transaction through the command's <c>Transaction</c> property, which the
    /// legacy <c>DeliveryTx</c> never exposed, and reports success.
    /// </summary>
    public static readonly Fault CommitsThroughCommand = new CommitsThroughCommandFault();

    /// <summary>Waits on nothing but the lease token (.NET only: cancelled at the lease deadline, then retried).</summary>
    public static readonly Fault WaitsForLease = new WaitsForLeaseFault();

    public sealed record NoFault : Fault;

    public sealed record FailOnceFault(FirstTime First) : Fault;

    public sealed record RejectOnceFault(FirstTime First) : Fault;

    public sealed record CommitsItselfFault : Fault;

    public sealed record StallsFault : Fault;

    public sealed record PauseFault(SemaphoreSlim Entered, SemaphoreSlim Release) : Fault;

    public sealed record ThrowsUnexpectedFault : Fault;

    public sealed record WaitsForLeaseFault : Fault;

    public sealed record CommitsThroughCommandFault : Fault;

    /// <summary>True exactly once (legacy <c>AtomicBool::swap(false)</c>).</summary>
    public sealed class FirstTime
    {
        private int _taken;

        public bool Take() => Interlocked.Exchange(ref _taken, 1) == 0;
    }
}

/// <summary>
/// The legacy <c>ProjectionConsumer</c>: folds <c>delta</c> into <c>fixture_projection</c>, accepting only a version 1
/// start or the next version, so any repeated or out-of-order delivery is rejected permanently.
/// </summary>
public sealed class ProjectionConsumer(string name, Fault? fault = null) : IOutboxConsumer
{
    public string Name { get; } = name;

    public Fault Fault { get; } = fault ?? Fault.None;

    public OutboxSubscription Subscription => new(Name, Increment.EventType, 1);

    public async Task HandleAsync(ClaimedEvent claimed, DeliveryTransaction transaction, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(claimed);
        ArgumentNullException.ThrowIfNull(transaction);
        var delta = JsonNode.Parse(claimed.Payload)?["delta"] is JsonValue value && value.TryGetValue<long>(out var parsed)
            ? parsed
            : throw new PermanentConsumerException("payload has no delta");
        int written;
        await using (var write = transaction.Sql("""
            INSERT INTO fixture_projection (consumer, id, amount, deliveries, last_version)
            SELECT $1, $2, $3, 1, $4
            WHERE $4 = 1 OR EXISTS (SELECT 1 FROM fixture_projection WHERE consumer = $1 AND id = $2)
            ON CONFLICT (consumer, id) DO UPDATE
            SET amount = fixture_projection.amount + EXCLUDED.amount,
                deliveries = fixture_projection.deliveries + 1,
                last_version = EXCLUDED.last_version
            WHERE fixture_projection.last_version + 1 = EXCLUDED.last_version
            """))
        {
            write.Parameters.AddWithValue(Name);
            write.Parameters.AddWithValue(claimed.AggregateId);
            write.Parameters.AddWithValue(delta);
            write.Parameters.AddWithValue(claimed.AggregateVersion);
            written = await write.ExecuteNonQueryAsync(cancellationToken);
        }
        if (written != 1)
        {
            throw new PermanentConsumerException("projection out of order");
        }
        switch (Fault)
        {
            case Fault.FailOnceFault failOnce when failOnce.First.Take():
                throw new RetryableConsumerException("fixture fails once");
            case Fault.RejectOnceFault rejectOnce when rejectOnce.First.Take():
                throw new PermanentConsumerException("fixture rejects once");
            case Fault.CommitsItselfFault:
                Assert.Throws<InvalidOperationException>(() => transaction.Sql("COMMIT"));
                break;
            case Fault.StallsFault:
                await using (var stall = transaction.Sql("SELECT pg_sleep(60)"))
                {
                    await stall.ExecuteNonQueryAsync(CancellationToken.None);
                }
                break;
            case Fault.PauseFault pause:
                pause.Entered.Release();
                await pause.Release.WaitAsync(cancellationToken);
                break;
            case Fault.ThrowsUnexpectedFault:
                throw new InvalidOperationException("an unexpected consumer bug");
            case Fault.CommitsThroughCommandFault:
                await using (var escape = transaction.Sql("SELECT 1"))
                {
                    await escape.Transaction!.CommitAsync(CancellationToken.None);
                }
                break;
            case Fault.WaitsForLeaseFault:
                await Task.Delay(Timeout.Infinite, cancellationToken);
                break;
            default:
                break;
        }
    }
}
