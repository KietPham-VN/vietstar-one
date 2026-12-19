using Npgsql;

namespace Vietstar.Outbox.Tests;

/// <summary>Port of the legacy <c>foundation/failures.rs</c>: retries, dead letters, operator recovery and crash recovery.</summary>
public sealed class FailureTests : OutboxTestBase
{
    [Fact]
    public async Task partial_failure_and_restarted_worker_preserve_successful_subscriber()
    {
        var id = await Host.CreateAsync();
        await Host.SubmitAsync(id, 0, 7, "one");
        await Host.SubmitAsync(id, 1, 3, "two");
        var stable = new ProjectionConsumer("a-stable");
        var failing = new ProjectionConsumer("z-failing", Fault.FailOnce());
        var worker = Host.Worker(stable, failing);
        Assert.Equal(1, (await worker.RunOnceAsync(Ct)).Retried);
        Assert.Equal(Row(7, 1), await Host.ProjectionAsync("a-stable", id));
        Assert.Null(await Host.ProjectionAsync("z-failing", id));
        var delayed = await Host.ScalarAsync<bool>(
            "SELECT next_attempt_at > clock_timestamp() FROM outbox_events WHERE aggregate_id = $1 AND aggregate_version = 1", id);
        Assert.True(delayed);
        var restarted = Host.Worker(stable, new ProjectionConsumer("z-failing"));
        Assert.Equal(0, (await restarted.RunOnceAsync(Ct)).Claimed);
        await Host.MakeDueAsync(id);
        Assert.Equal(1, (await restarted.RunOnceAsync(Ct)).Completed);
        Assert.Equal(Row(7, 1), await Host.ProjectionAsync("a-stable", id));
        Assert.Equal(Row(7, 1), await Host.ProjectionAsync("z-failing", id));
        Assert.Equal(1, (await restarted.RunOnceAsync(Ct)).Completed);
        Assert.Equal(Row(10, 2), await Host.ProjectionAsync("a-stable", id));
    }

    [Fact]
    public async Task exhausted_event_blocks_later_versions()
    {
        var id = await Host.CreateAsync();
        await Host.SubmitAsync(id, 0, 1, "one");
        await Host.SubmitAsync(id, 1, 1, "two");
        var policy = OutboxHost.Config with { MaxAttempts = 2 };
        for (var attempt = 1; attempt <= 2; attempt++)
        {
            var worker = Host.Worker(policy, new ProjectionConsumer("read-model", Fault.FailOnce()));
            var stats = await worker.RunOnceAsync(Ct);
            if (attempt == 1)
            {
                Assert.Equal(1, stats.Retried);
                await Host.MakeDueAsync(id);
            }
            else
            {
                Assert.Equal(1, stats.DeadLettered);
            }
        }
        Assert.Equal(("dead", 2), await Host.OutboxStateAsync(id, 1));
        Assert.Equal(("pending", 0), await Host.OutboxStateAsync(id, 2));
        var healthy = Host.Worker(new ProjectionConsumer("read-model"));
        Assert.Equal(0, (await healthy.RunOnceAsync(Ct)).Claimed);
        Assert.Null(await Host.ProjectionAsync("read-model", id));
    }

    [Fact]
    public async Task permanent_failure_dead_letters_and_confirmed_replay_resumes_order()
    {
        var id = await Host.CreateAsync();
        await Host.SubmitAsync(id, 0, 4, "one");
        await Host.SubmitAsync(id, 1, 5, "two");
        var worker = Host.Worker(new ProjectionConsumer("read-model", Fault.RejectOnce()));
        var stats = await worker.RunOnceAsync(Ct);
        Assert.Equal((1L, 1L), (stats.Claimed, stats.DeadLettered));
        Assert.Equal(("dead", 1), await Host.OutboxStateAsync(id, 1));
        Assert.Equal(0, (await worker.RunOnceAsync(Ct)).Claimed);

        var dead = await OutboxOperations.DeadLettersAsync(Host.Source, 10, Ct);
        var letter = Assert.Single(dead);
        Assert.Equal((1L, "handler_permanent"), (letter.AggregateVersion, letter.LastFailure));
        var blocked = await Host.EventIdAsync(id, 2);
        await AssertNotDeadAsync(OutboxOperations.ReplayDeadAsync(Host.Source, blocked, "operator check", Ct));
        await AssertReasonRefusedAsync(OutboxOperations.ReplayDeadAsync(Host.Source, dead[0].EventId, "  ", Ct));
        await OutboxOperations.ReplayDeadAsync(Host.Source, dead[0].EventId, "fixture bug fixed", Ct);
        await AssertNotDeadAsync(OutboxOperations.ReplayDeadAsync(Host.Source, dead[0].EventId, "again", Ct));
        Assert.Equal(0, (await OutboxOperations.StatusAsync(Host.Source, Ct)).Dead);
        Assert.Equal(["outbox.event.replayed"], await Host.OperatorAuditsAsync(dead[0].EventId));

        Assert.Equal(1, (await worker.RunOnceAsync(Ct)).Completed);
        Assert.Equal(1, (await worker.RunOnceAsync(Ct)).Completed);
        Assert.Equal(("completed", 1), await Host.OutboxStateAsync(id, 1));
        Assert.Equal(Row(9, 2), await Host.ProjectionAsync("read-model", id));
    }

    [Fact]
    public async Task consumer_that_ends_its_transaction_is_dead_lettered()
    {
        var id = await Host.CreateAsync();
        await Host.SubmitAsync(id, 0, 2, "one");
        var worker = Host.Worker(new ProjectionConsumer("read-model", Fault.CommitsItself));
        var stats = await worker.RunOnceAsync(Ct);
        Assert.Equal((1L, 1L), (stats.Claimed, stats.DeadLettered));
        Assert.Equal(("dead", 1), await Host.OutboxStateAsync(id, 1));
        Assert.Equal("handler_permanent", (await OutboxOperations.DeadLettersAsync(Host.Source, 10, Ct))[0].LastFailure);
        // Nothing the consumer wrote before trying to commit survived.
        Assert.Null(await Host.ProjectionAsync("read-model", id));
    }

    [Fact]
    public async Task claim_recovers_after_worker_crash_between_subscriber_commits()
    {
        var id = await Host.CreateAsync();
        await Host.SubmitAsync(id, 0, 8, "crash");

        var stable = new ProjectionConsumer("first");
        using var entered = new SemaphoreSlim(0);
        using var release = new SemaphoreSlim(0);
        // The crashing worker gets its own pool, so the test can kill exactly its connections, as the death of
        // its process would (the legacy test aborts the task, dropping its connections).
        const string crashing = "outbox-test-crashing-worker";
        await using var crashSource = NpgsqlDataSource.Create(
            new NpgsqlConnectionStringBuilder(Host.Database.ConnectionString) { ApplicationName = crashing }.ConnectionString);
        var worker = new OutboxWorker(crashSource, [stable, new ProjectionConsumer("second", Fault.Pause(entered, release))],
            OutboxHost.Config, Microsoft.Extensions.Logging.Abstractions.NullLogger<OutboxWorker>.Instance);
        var abandoned = Task.Run(() => worker.RunOnceAsync(Ct), Ct);
        Assert.True(await SignalledAsync(entered));
        var killed = await Host.ScalarAsync<long>("""
            SELECT count(*) FILTER (WHERE pg_terminate_backend(pid, 5000))
            FROM pg_stat_activity WHERE datname = current_database() AND application_name = $1
            """, crashing);
        Assert.True(killed >= 1);
        crashSource.Clear();
        Assert.Equal(Row(8, 1), await Host.ProjectionAsync("first", id));
        Assert.Null(await Host.ProjectionAsync("second", id));
        await Host.ExpireLeaseAsync(id);

        var restarted = Host.Worker(stable, new ProjectionConsumer("second"));
        Assert.Equal(1, (await restarted.RunOnceAsync(Ct)).Completed);
        Assert.Equal(("completed", 2), await Host.OutboxStateAsync(id, 1));
        Assert.Equal(Row(8, 1), await Host.ProjectionAsync("first", id));
        Assert.Equal(Row(8, 1), await Host.ProjectionAsync("second", id));

        // The dead worker's remains cannot acknowledge anything.
        release.Release();
        var remains = await abandoned.WaitAsync(Wait, Ct);
        Assert.Equal((0L, 1L), (remains.Completed, remains.LeaseLost));
        Assert.Equal(("completed", 2), await Host.OutboxStateAsync(id, 1));
    }

    [Fact]
    public async Task final_attempt_lost_ack_reconciles_committed_inbox()
    {
        var id = await Host.CreateAsync();
        await Host.SubmitAsync(id, 0, 3, "final");
        var worker = Host.Worker(OutboxHost.Config with { MaxAttempts = 1 }, new ProjectionConsumer("read-model"));
        Assert.Equal(1, (await worker.RunOnceAsync(Ct)).Completed);

        // Reconstruct the state left if the inbox/effect commit succeeded but the
        // process exited before writing the final acknowledgement.
        await Host.ExecuteAsync("""
            UPDATE outbox_events
            SET state = 'processing', processed_at = NULL, lease_owner = $2, lease_token = $3,
                lease_expires_at = clock_timestamp() - interval '1 second'
            WHERE aggregate_id = $1
            """, id, Guid.CreateVersion7(), Guid.CreateVersion7());
        var result = await worker.RunOnceAsync(Ct);
        Assert.Equal(1, result.Completed);
        Assert.Equal(0, result.Claimed);
        Assert.Equal(("completed", 1), await Host.OutboxStateAsync(id, 1));
        Assert.Equal(Row(3, 1), await Host.ProjectionAsync("read-model", id));
    }

    [Fact]
    public async Task replay_after_partial_delivery_runs_only_the_missing_subscriber()
    {
        var id = await Host.CreateAsync();
        await Host.SubmitAsync(id, 0, 4, "one");
        var worker = Host.Worker(new ProjectionConsumer("a-stable"), new ProjectionConsumer("z-rejecting", Fault.RejectOnce()));
        Assert.Equal(1, (await worker.RunOnceAsync(Ct)).DeadLettered);
        Assert.Equal(Row(4, 1), await Host.ProjectionAsync("a-stable", id));

        await OutboxOperations.ReplayDeadAsync(Host.Source, await Host.EventIdAsync(id, 1), "subscriber fixed", Ct);
        Assert.Equal(1, (await worker.RunOnceAsync(Ct)).Completed);
        // "a-stable" was not delivered twice: its inbox receipt survived the replay.
        Assert.Equal(Row(4, 1), await Host.ProjectionAsync("a-stable", id));
        Assert.Equal(Row(4, 1), await Host.ProjectionAsync("z-rejecting", id));
        var replays = await Host.ScalarAsync<int>("SELECT replay_count FROM outbox_events WHERE aggregate_id = $1", id);
        Assert.Equal(1, replays);
    }

    [Fact]
    public async Task skipping_a_dead_event_is_audited_and_unblocks_its_aggregate()
    {
        var id = await Host.CreateAsync();
        await Host.SubmitAsync(id, 0, 4, "one");
        await Host.SubmitAsync(id, 1, 5, "two");
        var worker = Host.Worker(new ProjectionConsumer("read-model", Fault.RejectOnce()));
        Assert.Equal(1, (await worker.RunOnceAsync(Ct)).DeadLettered);
        Assert.Equal(0, (await worker.RunOnceAsync(Ct)).Claimed);

        var dead = await Host.EventIdAsync(id, 1);
        await AssertReasonRefusedAsync(OutboxOperations.SkipDeadAsync(Host.Source, dead, "", Ct));
        await OutboxOperations.SkipDeadAsync(Host.Source, dead, "payload predates the v2 projection", Ct);
        await AssertNotDeadAsync(OutboxOperations.SkipDeadAsync(Host.Source, dead, "again", Ct));
        Assert.Equal(("skipped", 1), await Host.OutboxStateAsync(id, 1));
        Assert.Equal(["outbox.event.skipped"], await Host.OperatorAuditsAsync(dead));
        var status = await OutboxOperations.StatusAsync(Host.Source, Ct);
        Assert.Equal((0L, 1L), (status.Dead, status.Skipped));

        // Version 2 is delivered. The fixture projection only accepts a version 1
        // start, so the consumer rejects it: the event dead-letters on its own
        // merits instead of being silently dropped.
        var stats = await worker.RunOnceAsync(Ct);
        Assert.Equal(1, stats.Claimed);
        Assert.Equal(1, (await Host.OutboxStateAsync(id, 2)).Attempts);
    }
}
