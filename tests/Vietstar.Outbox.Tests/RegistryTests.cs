namespace Vietstar.Outbox.Tests;

/// <summary>Port of the legacy <c>foundation/registry.rs</c>: the shared subscriber registry fences mismatched workers.</summary>
public sealed class RegistryTests : OutboxTestBase
{
    [Fact]
    public async Task worker_with_a_different_registry_claims_and_acknowledges_nothing()
    {
        var id = await Host.CreateAsync();
        await Host.SubmitAsync(id, 0, 5, "one");

        // The deployed registry has two subscribers.
        var full = Host.Worker(new ProjectionConsumer("a"), new ProjectionConsumer("b"));
        Assert.Equal(new Registration(RegistrationOutcome.Registered, 1), await full.RegisterAsync(Ct));

        // A stale replica that only knows "a" must not complete the event for "b".
        var stale = Host.Worker(new ProjectionConsumer("a"));
        var mismatch = await Assert.ThrowsAsync<RegistryMismatchException>(() => stale.RunOnceAsync(Ct));
        Assert.Equal(1, mismatch.Generation);
        Assert.Equal(("pending", 0), await Host.OutboxStateAsync(id, 1));
        Assert.Null(await Host.ProjectionAsync("a", id));

        Assert.Equal(1, (await full.RunOnceAsync(Ct)).Completed);
        Assert.Equal(Row(5, 1), await Host.ProjectionAsync("a", id));
        Assert.Equal(Row(5, 1), await Host.ProjectionAsync("b", id));
    }

    [Fact]
    public async Task adopting_a_registry_fences_workers_of_the_previous_one()
    {
        var id = await Host.CreateAsync();
        await Host.SubmitAsync(id, 0, 2, "one");
        using var entered = new SemaphoreSlim(0);
        using var release = new SemaphoreSlim(0);
        var old = Host.Worker(new ProjectionConsumer("read-model", Fault.Pause(entered, release)));
        var oldAttempt = Task.Run(() => old.RunOnceAsync(Ct), Ct);
        Assert.True(await SignalledAsync(entered));

        // An operator deploys a registry with a second subscriber while the old
        // worker holds a live lease. Its delivery must not commit.
        var @new = Host.Worker(new ProjectionConsumer("read-model"), new ProjectionConsumer("search"));
        Assert.Equal(2, await @new.AdoptRegistryAsync(Ct));
        release.Release();
        var oldResult = await oldAttempt.WaitAsync(Wait, Ct);
        Assert.Equal(1, oldResult.LeaseLost);
        Assert.Null(await Host.ProjectionAsync("read-model", id));
        Assert.Equal(["outbox.registry.adopted"], await Host.OperatorAuditsAsync(Guid.Empty));

        await Host.ExpireLeaseAsync(id);
        Assert.Equal(1, (await @new.RunOnceAsync(Ct)).Completed);
        Assert.Equal(Row(2, 1), await Host.ProjectionAsync("read-model", id));
        Assert.Equal(Row(2, 1), await Host.ProjectionAsync("search", id));
    }
}
