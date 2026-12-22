using Microsoft.Extensions.DependencyInjection;
using Npgsql;
using Vietstar.Outbox;
using Vietstar.SharedKernel;

namespace Vietstar.Foundation.Tests;

/// <summary>
/// The guarantees of the single command transaction boundary (CQRS override): deterministic order, fail-closed
/// authorization also on replay, atomic domain + audit + outbox + receipt, no transaction bypass, safe
/// cancellation, nested commands refused.
/// </summary>
public sealed class CommandPipelineTests : IAsyncLifetime
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;
    private PipelineHost _host = null!;
    private readonly PrincipalId _alice = PrincipalId.Generate();

    public async ValueTask InitializeAsync()
    {
        _host = await PipelineHost.StartAsync(Ct);
        await _host.GrantAsync(_alice, "test.items.create");
        await _host.GrantAsync(_alice, "test.items.read");
    }

    public ValueTask DisposeAsync() => _host.DisposeAsync();

    private Task<ItemView> Create(CreateItem command, Actor? actor = null) =>
        _host.SendAsync<ItemView>(command, actor ?? Actor.Principal(_alice), Ct);

    [Fact]
    public async Task Steps_run_in_order_validate_authorize_handle()
    {
        await Create(new CreateItem(Guid.CreateVersion7(), "first"));
        Assert.Equal(["validate", "authorize", "handle"], _host.Probe.Steps);
    }

    [Fact]
    public async Task Committed_command_writes_domain_audit_and_outbox_together()
    {
        var id = Guid.CreateVersion7();
        var view = await Create(new CreateItem(id, "atomic"));

        Assert.Equal(new ItemView(id, "atomic", 1), view);
        Assert.Equal(1, await _host.CountAsync("test_items", $"id = '{id}'"));
        Assert.Equal(1, await _host.CountAsync("audit_records", $"resource_id = '{id}' AND action = 'test.item.created' AND actor_id = '{_alice.Value}'"));
        Assert.Equal(1, await _host.CountAsync("outbox_events",
            $"aggregate_id = '{id}' AND event_type = 'test.item.created' AND state = 'pending' AND payload = '{{\"item_id\": \"{id}\", \"version\": 1}}'::jsonb"));
    }

    [Fact]
    public async Task Invalid_input_is_reported_before_authorization()
    {
        var stranger = PrincipalId.Generate();
        var error = await Assert.ThrowsAsync<VietstarException>(() => Create(new CreateItem(Guid.CreateVersion7(), ""), Actor.Principal(stranger)));
        Assert.Equal(ErrorCode.InvalidInput, error.Code);
        Assert.DoesNotContain("authorize", _host.Probe.Steps);
    }

    [Fact]
    public async Task Denied_command_never_reaches_the_handler()
    {
        var error = await Assert.ThrowsAsync<VietstarException>(() => Create(new CreateItem(Guid.CreateVersion7(), "x"), Actor.Principal(PrincipalId.Generate())));
        Assert.Equal(ErrorCode.PermissionDenied, error.Code);
        Assert.Equal(0, _host.Probe.HandlerRuns);
        Assert.Equal(0, await _host.CountAsync("test_items"));
    }

    [Fact]
    public async Task Command_without_an_authorizer_is_refused()
    {
        var error = await Assert.ThrowsAsync<InvalidOperationException>(() =>
            _host.SendAsync<Mediator.Unit>(new UnguardedCommand(Guid.CreateVersion7()), Actor.Principal(_alice), Ct));
        Assert.Contains("IRequestAuthorizer", error.Message, StringComparison.Ordinal);
        Assert.Equal(0, _host.Probe.HandlerRuns);
        Assert.Equal(0, await _host.CountAsync("test_items"));
    }

    [Theory]
    [InlineData(After.Throw, ErrorCode.FailedPrecondition)]
    [InlineData(After.SerializationFailure, ErrorCode.ConcurrencyConflict)]
    public async Task Failure_after_writes_rolls_back_domain_audit_outbox_and_receipt(After after, ErrorCode expected)
    {
        var id = Guid.CreateVersion7();
        var error = await Assert.ThrowsAsync<VietstarException>(() => Create(new CreateItem(id, "doomed", "key-1", after)));

        Assert.Equal(expected, error.Code);
        Assert.Equal(0, await _host.CountAsync("test_items"));
        Assert.Equal(0, await _host.CountAsync("audit_records"));
        Assert.Equal(0, await _host.CountAsync("outbox_events"));
        Assert.Equal(0, await _host.CountAsync("command_idempotency"));
    }

    [Fact]
    public async Task Replay_returns_the_stored_response_without_running_the_handler()
    {
        var id = Guid.CreateVersion7();
        var first = await Create(new CreateItem(id, "once", "key-replay"));
        var second = await Create(new CreateItem(id, "once", "key-replay"));

        Assert.Equal(first, second);
        Assert.Equal(1, _host.Probe.HandlerRuns);
        Assert.Equal(1, await _host.CountAsync("outbox_events"));
        Assert.Equal(1, await _host.CountAsync("command_idempotency", "command = 'test.items.create'"));
    }

    [Fact]
    public async Task Keyed_command_takes_the_receipt_lock_once()
    {
        _host.Statements.Clear();
        await Create(new CreateItem(Guid.CreateVersion7(), "once", "key-lock"));

        // The advisory lock is held until the transaction ends: reading and writing the receipt share one (PERF-002).
        Assert.Equal(1, _host.Statements.Count("pg_advisory_xact_lock"));
        Assert.Equal(2, _host.Statements.Count("command_idempotency"));
        Assert.Equal(1, _host.Statements.TransactionEnds);
    }

    [Fact]
    public async Task Replay_checks_authorization_again()
    {
        var id = Guid.CreateVersion7();
        await Create(new CreateItem(id, "granted", "key-auth"));
        await _host.RevokeAsync(_alice, "test.items.create");

        var error = await Assert.ThrowsAsync<VietstarException>(() => Create(new CreateItem(id, "granted", "key-auth")));
        Assert.Equal(ErrorCode.PermissionDenied, error.Code);
        Assert.Equal(1, _host.Probe.HandlerRuns);
    }

    [Fact]
    public async Task Same_key_with_a_different_request_is_a_conflict()
    {
        await Create(new CreateItem(Guid.CreateVersion7(), "one", "key-conflict"));
        var error = await Assert.ThrowsAsync<VietstarException>(() => Create(new CreateItem(Guid.CreateVersion7(), "two", "key-conflict")));
        Assert.Equal(ErrorCode.Conflict, error.Code);
    }

    [Fact]
    public async Task Same_key_from_another_caller_is_independent()
    {
        var bob = PrincipalId.Generate();
        await _host.GrantAsync(bob, "test.items.create");
        await Create(new CreateItem(Guid.CreateVersion7(), "alice", "shared-key"));
        await Create(new CreateItem(Guid.CreateVersion7(), "bob", "shared-key"), Actor.Principal(bob));
        Assert.Equal(2, _host.Probe.HandlerRuns);
    }

    [Fact]
    public async Task Anonymous_caller_cannot_use_an_idempotency_key()
    {
        var error = await Assert.ThrowsAsync<VietstarException>(() => Create(new CreateItem(Guid.CreateVersion7(), "anon", "k"), Actor.Anonymous));
        Assert.Equal(ErrorCode.Unauthenticated, error.Code);
        Assert.DoesNotContain("authorize", _host.Probe.Steps);
    }

    [Fact]
    public async Task Concurrent_requests_with_one_key_run_the_handler_once()
    {
        var id = Guid.CreateVersion7();
        var results = await Task.WhenAll(Enumerable.Range(0, 8).Select(_ => Create(new CreateItem(id, "race", "key-race"))));

        Assert.All(results, r => Assert.Equal(results[0], r));
        Assert.Equal(1, _host.Probe.HandlerRuns);
        Assert.Equal(1, await _host.CountAsync("test_items"));
    }

    [Theory]
    [InlineData(After.BeginTransaction)]
    [InlineData(After.CommitViaSql)]
    public async Task Handler_cannot_control_the_transaction(After after)
    {
        await Assert.ThrowsAnyAsync<Exception>(() => Create(new CreateItem(Guid.CreateVersion7(), "sneaky", null, after)));
        Assert.Equal(0, await _host.CountAsync("test_items"));
        Assert.Equal(0, await _host.CountAsync("outbox_events"));
    }

    [Fact]
    public async Task Nested_command_is_refused_and_nothing_commits()
    {
        await Assert.ThrowsAsync<InvalidOperationException>(() => Create(new CreateItem(Guid.CreateVersion7(), "outer", null, After.NestedCommand)));
        Assert.Equal(0, await _host.CountAsync("test_items"));
    }

    [Fact]
    public async Task Cancellation_before_commit_leaves_nothing_behind()
    {
        using var cancel = new CancellationTokenSource();
        var id = Guid.CreateVersion7();
        await Assert.ThrowsAnyAsync<OperationCanceledException>(() =>
            _host.SendAsync<ItemView>(new CreateItem(id, "cancelled", "key-cancel", After.CancelToken) { Cancel = cancel }, Actor.Principal(_alice), cancel.Token));

        Assert.Equal(0, await _host.CountAsync("test_items"));
        Assert.Equal(0, await _host.CountAsync("command_idempotency"));
        // The same key can be used again: the cancelled attempt left no receipt.
        var retried = await Create(new CreateItem(id, "cancelled", "key-cancel"));
        Assert.Equal(id, retried.Id);
    }

    [Fact]
    public async Task Receipt_keeps_the_legacy_shape()
    {
        var id = Guid.CreateVersion7();
        await Create(new CreateItem(id, "shape", "key-shape"));
        Assert.Equal(1, await _host.CountAsync("command_idempotency",
            $"caller_id = '{_alice.Value}' AND key_hash = sha256('key-shape'::bytea) AND fingerprint = sha256(convert_to('[\"{id}\",\"shape\"]', 'UTF8'))"
            + $" AND response = '{{\"id\": \"{id}\", \"name\": \"shape\", \"version\": 1}}'::jsonb AND expires_at - completed_at = interval '24 hours'"));
    }

    [Fact]
    public async Task Expired_receipts_can_be_reused_and_cleaned_without_removing_active_receipts()
    {
        const string Expire = "UPDATE command_idempotency SET completed_at = clock_timestamp() - interval '2 hours', expires_at = clock_timestamp() - interval '1 hour'";
        await Create(new CreateItem(Guid.CreateVersion7(), "first", "reusable"));
        await _host.ExecuteAsync(Expire);
        // Once its receipt expired the key is free again: different inputs run instead of conflicting.
        var reused = await Create(new CreateItem(Guid.CreateVersion7(), "second", "reusable"));
        Assert.Equal("second", reused.Name);
        var live = await Create(new CreateItem(Guid.CreateVersion7(), "live", "live"));
        await _host.ExecuteAsync(Expire + " WHERE key_hash = sha256('reusable'::bytea)");

        Assert.Equal(1, await CleanupAsync(1));
        Assert.Equal(0, await CleanupAsync(1));
        Assert.Equal(1, await _host.CountAsync("command_idempotency", "key_hash = sha256('live'::bytea)"));
        Assert.Equal(1, await _host.CountAsync("command_idempotency"));
        // The live receipt still replays.
        Assert.Equal(live, await Create(new CreateItem(live.Id, "live", "live")));
        Assert.Equal(3, _host.Probe.HandlerRuns);
        foreach (var limit in new[] { 0, OutboxOperations.MaxReceiptCleanupBatch + 1 })
        {
            await Assert.ThrowsAsync<ArgumentOutOfRangeException>(() => CleanupAsync(limit));
        }
    }

    /// <summary>One cleanup batch, as the worker's housekeeping runs it.</summary>
    private Task<long> CleanupAsync(int limit) =>
        OutboxOperations.CleanupExpiredReceiptsAsync(_host.Services.GetRequiredService<NpgsqlDataSource>(), limit, Ct);
}
