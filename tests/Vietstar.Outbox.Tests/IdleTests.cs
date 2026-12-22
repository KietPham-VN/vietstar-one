using Microsoft.Extensions.Logging.Abstractions;
using Npgsql;
using Vietstar.TestSupport;

namespace Vietstar.Outbox.Tests;

/// <summary>
/// What a worker with nothing to deliver sends to the database (PERF-003): one probe for exhausted events and one
/// claim per poll, and the registry comparison only when the last one is old.
/// </summary>
public sealed class IdleTests : OutboxTestBase
{
    private readonly StatementLog _log = new();
    private NpgsqlDataSource? _source;

    private OutboxWorker Counted(OutboxWorkerOptions options, params IOutboxConsumer[] consumers)
    {
        _source ??= _log.CreateDataSource(Host.Database.ConnectionString);
        return new OutboxWorker(_source, consumers, options, NullLogger<OutboxWorker>.Instance);
    }

    [Fact]
    public async Task idle_poll_sends_two_statements_and_no_transaction()
    {
        var worker = Counted(OutboxHost.Config, new ProjectionConsumer("read-model"));
        Assert.Equal(0, (await worker.RunOnceAsync(Ct)).Claimed);

        _log.Clear();
        for (var poll = 0; poll < 5; poll++)
        {
            Assert.Equal(0, (await worker.RunOnceAsync(Ct)).Claimed);
        }

        Assert.Equal(10, _log.Statements.Count);
        Assert.Equal(0, _log.TransactionEnds);
        Assert.Equal(0, _log.Count("outbox_registry (consumers"));
        if (_source is not null)
        {
            await _source.DisposeAsync();
        }
    }

    [Fact]
    public async Task idle_worker_compares_the_registry_again_once_the_interval_has_passed()
    {
        var stale = Counted(OutboxHost.Config with { RegistryCheckInterval = TimeSpan.Zero }, new ProjectionConsumer("a"));
        Assert.Equal(0, (await stale.RunOnceAsync(Ct)).Claimed);

        var adopted = Host.Worker(new ProjectionConsumer("a"), new ProjectionConsumer("b"));
        Assert.Equal(2, await adopted.AdoptRegistryAsync(Ct));

        var mismatch = await Assert.ThrowsAsync<RegistryMismatchException>(() => stale.RunOnceAsync(Ct));
        Assert.Equal(2, mismatch.Generation);
        if (_source is not null)
        {
            await _source.DisposeAsync();
        }
    }

    [Fact]
    public async Task superseded_worker_moves_no_event_before_it_compares_the_registry_again()
    {
        var id = await Host.CreateAsync();
        var stale = Counted(OutboxHost.Config with { RegistryCheckInterval = TimeSpan.FromHours(1) }, new ProjectionConsumer("a"));
        Assert.Equal(0, (await stale.RunOnceAsync(Ct)).Claimed);

        var adopted = Host.Worker(new ProjectionConsumer("a"), new ProjectionConsumer("b"));
        Assert.Equal(2, await adopted.AdoptRegistryAsync(Ct));
        await Host.SubmitAsync(id, 0, 5, "one");

        // Still inside its interval, the stale worker does not compare the registry: the fence in the claim stops it.
        Assert.Equal(0, (await stale.RunOnceAsync(Ct)).Claimed);
        Assert.Equal(("pending", 0), await Host.OutboxStateAsync(id, 1));
        Assert.Null(await Host.ProjectionAsync("a", id));

        Assert.Equal(1, (await adopted.RunOnceAsync(Ct)).Completed);
        Assert.Equal(Row(5, 1), await Host.ProjectionAsync("b", id));
        if (_source is not null)
        {
            await _source.DisposeAsync();
        }
    }
}
