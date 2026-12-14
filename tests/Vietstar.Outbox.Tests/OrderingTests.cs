using Npgsql;
using Vietstar.SharedKernel;

namespace Vietstar.Outbox.Tests;

/// <summary>Port of the legacy <c>foundation/ordering.rs</c>: per-aggregate order and exactly-once delivery under concurrency.</summary>
public sealed class OrderingTests : OutboxTestBase
{
    [Fact]
    public async Task concurrent_updates_and_workers_preserve_version_order()
    {
        var id = await Host.CreateAsync();
        var other = await Host.CreateAsync();
        var a = Host.SubmitAsync(id, 0, 2, "a");
        var b = Host.SubmitAsync(id, 0, 2, "b");
        try
        {
            await Task.WhenAll(a, b);
        }
        catch (VietstarException)
        {
            // One of them is expected to lose; asserted below.
        }
        var (winner, loser) = a.IsCompletedSuccessfully ? (a, b) : (b, a);
        Assert.Equal(1, await winner);
        var conflict = await Assert.ThrowsAsync<VietstarException>(() => loser);
        Assert.Equal(ErrorCode.ConcurrencyConflict, conflict.Code);
        await Host.SubmitAsync(id, 1, 3, "next");
        await Host.SubmitAsync(other, 0, 4, "other");

        var w1 = Host.Worker(new ProjectionConsumer("read-model"));
        var w2 = Host.Worker(new ProjectionConsumer("read-model"));
        var first = w1.RunOnceAsync(Ct);
        var second = w2.RunOnceAsync(Ct);
        var completed = (await first).Completed + (await second).Completed;
        Assert.InRange(completed, 2, 3);
        _ = await w1.RunOnceAsync(Ct);
        Assert.Equal(Row(5, 2), await Host.ProjectionAsync("read-model", id));
        Assert.Equal(Row(4, 1), await Host.ProjectionAsync("read-model", other));
        Assert.Equal(("completed", 1), await Host.OutboxStateAsync(id, 1));
        Assert.Equal(("completed", 1), await Host.OutboxStateAsync(id, 2));
        Assert.Equal(("completed", 1), await Host.OutboxStateAsync(other, 1));
    }

    [Fact]
    public async Task unsubscribed_event_types_do_not_block_subscribed_successors()
    {
        var id = await Host.CreateAsync();
        // The unrouted event precedes the routed one in (version, event ID) order.
        var unrouted = await Host.EnqueueUnsubscribedAsync(id, 1);
        await Host.SubmitAsync(id, 0, 6, "one");
        await Host.SubmitAsync(id, 1, 1, "two");

        var worker = Host.Worker(new ProjectionConsumer("read-model"));
        Assert.Equal(1, (await worker.RunOnceAsync(Ct)).Completed);
        Assert.Equal(1, (await worker.RunOnceAsync(Ct)).Completed);
        Assert.Equal(Row(7, 2), await Host.ProjectionAsync("read-model", id));
        await using var command = Host.Source.CreateCommand("SELECT state, attempt_count FROM outbox_events WHERE event_id = $1");
        command.Parameters.AddWithValue(unrouted);
        await using var reader = await command.ExecuteReaderAsync(Ct);
        Assert.True(await reader.ReadAsync(Ct));
        Assert.Equal(("pending", 0), (reader.GetString(0), reader.GetInt32(1)));
    }

    [Fact]
    public async Task claim_skips_a_locked_aggregate_without_overtaking_its_head()
    {
        var locked = await Host.CreateAsync();
        var independent = await Host.CreateAsync();
        await Host.SubmitAsync(locked, 0, 1, "first");
        await Host.SubmitAsync(locked, 1, 1, "second");
        await Host.SubmitAsync(independent, 0, 1, "independent");

        await using var connection = await Host.Source.OpenConnectionAsync(Ct);
        await using var lockTransaction = await connection.BeginTransactionAsync(Ct);
        await using (var lockRow = new NpgsqlCommand(
            "SELECT event_id FROM outbox_events WHERE aggregate_id = $1 AND aggregate_version = 1 FOR UPDATE", connection, lockTransaction))
        {
            lockRow.Parameters.AddWithValue(locked);
            await lockRow.ExecuteNonQueryAsync(Ct);
        }
        var worker = Host.Worker(new ProjectionConsumer("read-model"));
        var result = await worker.RunOnceAsync(Ct).WaitAsync(Wait, Ct);
        Assert.Equal(1, result.Completed);
        Assert.Equal(Row(1, 1), await Host.ProjectionAsync("read-model", independent));
        Assert.Equal(("pending", 0), await Host.OutboxStateAsync(locked, 2));

        await lockTransaction.RollbackAsync(Ct);
        Assert.Equal(1, (await worker.RunOnceAsync(Ct)).Completed);
        Assert.Equal(1, (await worker.RunOnceAsync(Ct)).Completed);
        Assert.Equal(Row(2, 2), await Host.ProjectionAsync("read-model", locked));
    }

    [Fact]
    public async Task concurrent_workers_deliver_each_event_once_in_aggregate_order()
    {
        var aggregates = new List<Guid>();
        for (var i = 0; i < 3; i++)
        {
            var id = await Host.CreateAsync();
            for (var version = 0; version < 5; version++)
            {
                await Host.SubmitAsync(id, version, 1, $"{id}-{version}");
            }
            aggregates.Add(id);
        }
        static IOutboxConsumer[] Consumers() => [new ProjectionConsumer("read-model"), new ProjectionConsumer("search")];
        var workers = new List<Task<long>>();
        for (var i = 0; i < 4; i++)
        {
            var worker = Host.Worker(Consumers());
            workers.Add(Task.Run(async () =>
            {
                long completed = 0;
                for (var run = 0; run < 40; run++)
                {
                    completed += (await worker.RunOnceAsync(Ct)).Completed;
                }
                return completed;
            }, Ct));
        }
        long total = 0;
        foreach (var worker in workers)
        {
            total += await worker.WaitAsync(TimeSpan.FromSeconds(60), Ct);
        }
        Assert.Equal(15, total);
        foreach (var id in aggregates)
        {
            // The projection rejects any out-of-order or repeated version.
            Assert.Equal(Row(5, 5), await Host.ProjectionAsync("read-model", id));
            Assert.Equal(Row(5, 5), await Host.ProjectionAsync("search", id));
        }
        Assert.Equal(30, await Host.ScalarAsync<long>("SELECT count(*) FROM consumer_inbox"));
    }
}
