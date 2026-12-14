using System.Diagnostics;

namespace Vietstar.Outbox.Tests;

/// <summary>Port of the legacy <c>foundation/leases.rs</c>: lease fencing, takeover, shutdown drain and statement bounds.</summary>
public sealed class LeaseTests : OutboxTestBase
{
    [Fact]
    public async Task expired_lease_fences_old_transaction_and_recovers()
    {
        var id = await Host.CreateAsync();
        await Host.SubmitAsync(id, 0, 9, "one");
        using var entered = new SemaphoreSlim(0);
        using var release = new SemaphoreSlim(0);
        var old = Host.Worker(new ProjectionConsumer("read-model", Fault.Pause(entered, release)));
        var oldAttempt = Task.Run(() => old.RunOnceAsync(Ct), Ct);
        Assert.True(await SignalledAsync(entered));
        await Host.ExpireLeaseAsync(id);
        var @new = Host.Worker(new ProjectionConsumer("read-model"));
        var newAttempt = Task.Run(() => @new.RunOnceAsync(Ct), Ct);
        await Host.WaitForAttemptsAsync(id, 1, 2, Wait);
        release.Release();
        var oldResult = await oldAttempt.WaitAsync(Wait, Ct);
        Assert.Equal(1, oldResult.LeaseLost);
        var newResult = await newAttempt.WaitAsync(Wait, Ct);
        Assert.Equal(1, newResult.Completed);
        Assert.Equal(("completed", 2), await Host.OutboxStateAsync(id, 1));
        Assert.Equal(Row(9, 1), await Host.ProjectionAsync("read-model", id));
    }

    [Fact]
    public async Task shutdown_drains_current_claim_without_taking_next()
    {
        var id = await Host.CreateAsync();
        await Host.SubmitAsync(id, 0, 1, "one");
        await Host.SubmitAsync(id, 1, 1, "two");
        using var entered = new SemaphoreSlim(0);
        using var release = new SemaphoreSlim(0);
        var worker = Host.Worker(new ProjectionConsumer("read-model", Fault.Pause(entered, release)));
        using var shutdown = new CancellationTokenSource();
        var run = Task.Run(() => worker.RunAsync(shutdown.Token), Ct);
        Assert.True(await SignalledAsync(entered));
        await shutdown.CancelAsync();
        Assert.False(run.IsCompleted);
        release.Release();
        await run.WaitAsync(Wait, Ct);
        Assert.Equal(("completed", 1), await Host.OutboxStateAsync(id, 1));
        Assert.Equal(("pending", 0), await Host.OutboxStateAsync(id, 2));
    }

    [Fact]
    public async Task statement_outliving_the_lease_is_cancelled_by_the_database()
    {
        var id = await Host.CreateAsync();
        await Host.SubmitAsync(id, 0, 3, "one");
        var worker = Host.Worker(OutboxHost.Config with { LeaseDuration = TimeSpan.FromMilliseconds(400) },
            new ProjectionConsumer("read-model", Fault.Stalls));
        var started = Stopwatch.StartNew();
        var stats = await worker.RunOnceAsync(Ct);
        Assert.True(started.Elapsed < TimeSpan.FromSeconds(10));
        Assert.Equal(1, stats.Claimed);
        Assert.Equal(0, stats.Completed);
        // The backend that ran pg_sleep was cancelled, not left running.
        var sleeping = await Host.ScalarAsync<long>(
            "SELECT count(*) FROM pg_stat_activity WHERE query LIKE 'SELECT pg_sleep(60)%' AND state = 'active'");
        Assert.Equal(0, sleeping);
        Assert.Null(await Host.ProjectionAsync("read-model", id));
    }

    [Fact]
    public async Task finish_after_lease_takeover_cannot_overwrite_the_new_owner()
    {
        var id = await Host.CreateAsync();
        await Host.SubmitAsync(id, 0, 1, "one");
        using var entered = new SemaphoreSlim(0);
        using var release = new SemaphoreSlim(0);
        var old = Host.Worker(new ProjectionConsumer("read-model", Fault.Pause(entered, release)));
        var oldAttempt = Task.Run(() => old.RunOnceAsync(Ct), Ct);
        Assert.True(await SignalledAsync(entered));
        await Host.ExpireLeaseAsync(id);

        // A second worker takes the event over and holds it.
        using var heldEntered = new SemaphoreSlim(0);
        using var heldRelease = new SemaphoreSlim(0);
        var holder = Host.Worker(new ProjectionConsumer("read-model", Fault.Pause(heldEntered, heldRelease)));
        var holderAttempt = Task.Run(() => holder.RunOnceAsync(Ct), Ct);
        // The new owner claims the event, then waits on the stale transaction's
        // uncommitted inbox row.
        await Host.WaitForAttemptsAsync(id, 1, 2, Wait);
        var tokenBefore = await Host.ScalarAsync<Guid>("SELECT lease_token FROM outbox_events WHERE aggregate_id = $1", id);

        // The stale worker wakes up: its fence and its finish must both miss.
        release.Release();
        var stale = await oldAttempt.WaitAsync(Wait, Ct);
        Assert.Equal(1, stale.LeaseLost);
        Assert.True(await SignalledAsync(heldEntered));
        var tokenAfter = await Host.ScalarAsync<Guid>("SELECT lease_token FROM outbox_events WHERE aggregate_id = $1", id);
        var (state, attempts) = await Host.OutboxStateAsync(id, 1);
        Assert.Equal((tokenBefore, 2, "processing"), (tokenAfter, attempts, state));
        Assert.Null(await Host.ProjectionAsync("read-model", id));

        heldRelease.Release();
        var held = await holderAttempt.WaitAsync(Wait, Ct);
        Assert.Equal(1, held.Completed);
        Assert.Equal(Row(1, 1), await Host.ProjectionAsync("read-model", id));
    }
}
