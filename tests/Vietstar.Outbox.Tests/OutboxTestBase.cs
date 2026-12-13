namespace Vietstar.Outbox.Tests;

/// <summary>One fresh <see cref="OutboxHost"/> per test, like the legacy <c>#[sqlx::test]</c> pool.</summary>
public abstract class OutboxTestBase : IAsyncLifetime
{
    /// <summary>How long a test waits for a signal or a background run (the legacy 5 s timeouts).</summary>
    protected static readonly TimeSpan Wait = TimeSpan.FromSeconds(5);

    protected static CancellationToken Ct => TestContext.Current.CancellationToken;

    protected OutboxHost Host { get; private set; } = null!;

    public async ValueTask InitializeAsync() => Host = await OutboxHost.StartAsync(Ct);

    public async ValueTask DisposeAsync()
    {
        await Host.DisposeAsync();
        GC.SuppressFinalize(this);
    }

    protected static ProjectionRow Row(long amount, long deliveries) => new(amount, deliveries);

    /// <summary>Legacy <c>RecoveryError::NotDead</c>.</summary>
    protected static async Task AssertNotDeadAsync(Task recovery)
    {
        var error = await Assert.ThrowsAsync<RecoveryRefusedException>(() => recovery);
        Assert.Equal("no dead event has that ID", error.Message);
    }

    /// <summary>Legacy <c>RecoveryError::Reason</c>.</summary>
    protected static async Task AssertReasonRefusedAsync(Task recovery)
    {
        var error = await Assert.ThrowsAsync<RecoveryRefusedException>(() => recovery);
        Assert.Equal("a reason of 1 to 500 characters is required", error.Message);
    }

    protected static async Task<bool> SignalledAsync(SemaphoreSlim signal) => await signal.WaitAsync(Wait, Ct);
}
