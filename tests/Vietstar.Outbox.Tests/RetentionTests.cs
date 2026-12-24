namespace Vietstar.Outbox.Tests;

/// <summary>Port of the legacy <c>foundation/retention.rs</c>: retention removes only finished and unroutable events.</summary>
public sealed class RetentionTests : OutboxTestBase
{
    private static readonly Purged Nothing = new(0, 0);

    [Fact]
    public async Task retention_removes_only_finished_and_unroutable_events()
    {
        var id = await Host.CreateAsync();
        var unrouted = await Host.EnqueueUnsubscribedAsync(id, 1);
        await Host.SubmitAsync(id, 0, 1, "one");
        await Host.SubmitAsync(id, 1, 1, "two");
        await Host.SubmitAsync(id, 2, 1, "three");
        var worker = Host.Worker(new ProjectionConsumer("read-model"));
        Assert.Equal(1, (await worker.RunOnceAsync(Ct)).Completed);
        var completed = await Host.EventIdAsync(id, 1);
        // Version 2 is dead, version 3 waits behind it.
        var dead = await Host.EventIdAsync(id, 2);
        await Host.ExecuteAsync("""
            UPDATE outbox_events SET state = 'dead', attempt_count = 3, last_failure = 'handler_permanent',
                processed_at = clock_timestamp() WHERE event_id = $1
            """, dead);
        var waiting = await Host.EventIdAsync(id, 3);

        // Nothing is old enough yet.
        Assert.Equal(Nothing, await OutboxOperations.PurgeAsync(Host.Source, TimeSpan.FromSeconds(3600), 100, Ct));
        await Host.ExecuteAsync("""
            UPDATE outbox_events SET created_at = created_at - INTERVAL '2 days',
                processed_at = processed_at - INTERVAL '2 days'
            """);
        Assert.Equal(new Purged(Finished: 1, Unrouted: 1), await OutboxOperations.PurgeAsync(Host.Source, TimeSpan.FromSeconds(86_400), 100, Ct));
        var remaining = new List<Guid>();
        await using (var command = Host.Source.CreateCommand("SELECT event_id FROM outbox_events ORDER BY event_id"))
        await using (var reader = await command.ExecuteReaderAsync(Ct))
        {
            while (await reader.ReadAsync(Ct))
            {
                remaining.Add(reader.GetGuid(0));
            }
        }
        // PostgreSQL (like the legacy uuid::Uuid) orders uuids by their bytes, which is the order of their hex text;
        // Guid.CompareTo orders differently.
        var expected = new[] { dead, waiting }.OrderBy(static g => g.ToString("N"), StringComparer.Ordinal).ToList();
        Assert.Equal(expected, remaining);
        Assert.False(remaining.Contains(completed) || remaining.Contains(unrouted));
        Assert.Equal(0, await Host.ScalarAsync<long>("SELECT count(*) FROM consumer_inbox"));

        // The removed event is gone for good: a replay finds nothing to run again.
        await AssertNotDeadAsync(OutboxOperations.ReplayDeadAsync(Host.Source, completed, "retry", Ct));
        Assert.Equal(0, (await worker.RunOnceAsync(Ct)).Claimed);
        Assert.Equal(Row(1, 1), await Host.ProjectionAsync("read-model", id));
    }

    [Fact]
    public async Task retention_keeps_unattempted_events_a_registered_route_covers()
    {
        var id = await Host.CreateAsync();
        await Host.SubmitAsync(id, 0, 1, "one");
        await Host.ExecuteAsync("UPDATE outbox_events SET created_at = created_at - INTERVAL '2 days'");
        // No registry yet: no route covers it, so it is unroutable backlog.
        // Register first, as a deployed worker does, and it must stay.
        var worker = Host.Worker(new ProjectionConsumer("read-model"));
        await worker.RegisterAsync(Ct);
        Assert.Equal(Nothing, await OutboxOperations.PurgeAsync(Host.Source, TimeSpan.FromSeconds(86_400), 100, Ct));
        Assert.Equal(1, (await worker.RunOnceAsync(Ct)).Completed);
    }

    [Fact]
    public async Task backlog_counts_routed_events_only_and_ages_the_oldest()
    {
        var id = await Host.CreateAsync();
        await Host.EnqueueUnsubscribedAsync(id, 1);
        await Host.SubmitAsync(id, 0, 1, "one");
        var worker = Host.Worker(new ProjectionConsumer("read-model"));
        // Without a registry no event has a subscriber.
        Assert.Equal(new OutboxBacklog(0, 0, 0), await OutboxOperations.BacklogAsync(Host.Source, Ct));

        await worker.RegisterAsync(Ct);
        await Host.ExecuteAsync("UPDATE outbox_events SET created_at = created_at - INTERVAL '10 minutes'");
        var waiting = await OutboxOperations.BacklogAsync(Host.Source, Ct);
        Assert.Equal((1, 0), (waiting.Waiting, waiting.Dead));
        Assert.InRange(waiting.OldestWaitingSeconds, 600, 660);

        Assert.Equal(1, (await worker.RunOnceAsync(Ct)).Completed);
        Assert.Equal(new OutboxBacklog(0, 0, 0), await OutboxOperations.BacklogAsync(Host.Source, Ct));

        await Host.ExecuteAsync("UPDATE outbox_events SET state = 'dead', last_failure = 'handler_permanent' WHERE state = 'completed'");
        Assert.Equal(new OutboxBacklog(0, 0, 1), await OutboxOperations.BacklogAsync(Host.Source, Ct));
    }
}
