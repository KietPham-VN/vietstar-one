namespace Vietstar.Outbox.Tests;

/// <summary>
/// Behaviour the .NET engine has where the legacy Rust types made the case impossible or implicit: consumers can
/// throw any exception, and the lease bound is a cancellation token instead of a dropped future.
/// </summary>
public sealed class DotnetBehaviourTests : OutboxTestBase
{
    [Fact]
    public async Task unexpected_consumer_exception_is_retried_and_rolled_back()
    {
        var id = await Host.CreateAsync();
        await Host.SubmitAsync(id, 0, 6, "one");
        var worker = Host.Worker(new ProjectionConsumer("read-model", Fault.ThrowsUnexpected));
        var stats = await worker.RunOnceAsync(Ct);
        Assert.Equal((1L, 1L, 0L), (stats.Claimed, stats.Retried, stats.DeadLettered));
        Assert.Equal(("pending", 1), await Host.OutboxStateAsync(id, 1));
        Assert.Equal("handler_retryable",
            await Host.ScalarAsync<string>("SELECT last_failure FROM outbox_events WHERE aggregate_id = $1", id));
        // The write before the exception rolled back with the delivery transaction.
        Assert.Null(await Host.ProjectionAsync("read-model", id));
        Assert.Equal(0, await Host.ScalarAsync<long>("SELECT count(*) FROM consumer_inbox"));

        await Host.MakeDueAsync(id);
        Assert.Equal(1, (await Host.Worker(new ProjectionConsumer("read-model")).RunOnceAsync(Ct)).Completed);
        Assert.Equal(Row(6, 1), await Host.ProjectionAsync("read-model", id));
    }

    [Fact]
    public async Task consumer_cancelled_at_the_lease_deadline_is_retried_not_dead_lettered()
    {
        var id = await Host.CreateAsync();
        await Host.SubmitAsync(id, 0, 2, "one");
        var worker = Host.Worker(OutboxHost.Config with { LeaseDuration = TimeSpan.FromMilliseconds(300) },
            new ProjectionConsumer("read-model", Fault.WaitsForLease));
        var stats = await worker.RunOnceAsync(Ct).WaitAsync(Wait, Ct);
        Assert.Equal((1L, 0L, 0L), (stats.Claimed, stats.Completed, stats.DeadLettered));
        // The retry is acknowledged when the finish beats the database lease, otherwise the lease simply
        // expires; either way the event stays deliverable with its attempt counted.
        Assert.Equal(1, stats.Retried + stats.LeaseLost);
        var (state, attempts) = await Host.OutboxStateAsync(id, 1);
        Assert.Contains(state, new[] { "pending", "processing" });
        Assert.Equal(1, attempts);
        Assert.Null(await Host.ProjectionAsync("read-model", id));

        await Host.ExecuteAsync("""
            UPDATE outbox_events SET next_attempt_at = clock_timestamp(),
                -- LEAST ignores NULL: a pending event (the retry won) keeps its empty lease.
                lease_expires_at = CASE WHEN lease_expires_at IS NULL THEN NULL
                    ELSE LEAST(lease_expires_at, clock_timestamp()) END
            WHERE aggregate_id = $1
            """, id);
        Assert.Equal(1, (await Host.Worker(new ProjectionConsumer("read-model")).RunOnceAsync(Ct)).Completed);
        Assert.Equal(("completed", 2), await Host.OutboxStateAsync(id, 1));
        Assert.Equal(Row(2, 1), await Host.ProjectionAsync("read-model", id));
    }

    [Fact]
    public async Task consumer_that_commits_through_the_command_is_dead_lettered()
    {
        var id = await Host.CreateAsync();
        await Host.SubmitAsync(id, 0, 2, "one");
        var worker = Host.Worker(new ProjectionConsumer("read-model", Fault.CommitsThroughCommand));
        var stats = await worker.RunOnceAsync(Ct);
        // As for a delivery transaction that escaped in the legacy worker: effects committed outside the fence
        // must be surfaced to an operator, never retried as if they had rolled back.
        Assert.Equal((1L, 1L, 0L), (stats.Claimed, stats.DeadLettered, stats.Retried));
        Assert.Equal(("dead", 1), await Host.OutboxStateAsync(id, 1));
        Assert.Equal("handler_permanent", (await OutboxOperations.DeadLettersAsync(Host.Source, 10, Ct))[0].LastFailure);
        // Its write and inbox receipt did commit, which is why a retry would silently skip it.
        Assert.Equal(Row(2, 1), await Host.ProjectionAsync("read-model", id));
        Assert.Equal(1, await Host.ScalarAsync<long>("SELECT count(*) FROM consumer_inbox"));
    }
}
