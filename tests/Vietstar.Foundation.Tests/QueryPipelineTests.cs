using Vietstar.SharedKernel;

namespace Vietstar.Foundation.Tests;

public sealed class QueryPipelineTests : IAsyncLifetime
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;
    private PipelineHost _host = null!;
    private readonly PrincipalId _reader = PrincipalId.Generate();

    public async ValueTask InitializeAsync()
    {
        _host = await PipelineHost.StartAsync(Ct);
        await _host.GrantAsync(_reader, "test.items.read");
    }

    public ValueTask DisposeAsync() => _host.DisposeAsync();

    [Fact]
    public async Task Query_reads_through_its_snapshot()
    {
        var id = Guid.CreateVersion7();
        await _host.ExecuteAsync($"INSERT INTO test_items VALUES ('{id}', 'seeded', 3)");
        var item = await _host.SendAsync<ItemView?>(new GetItem(id), Actor.Principal(_reader), Ct);
        Assert.Equal(new ItemView(id, "seeded", 3), item);
    }

    [Fact]
    public async Task Query_cannot_write()
    {
        var error = await Assert.ThrowsAnyAsync<Exception>(() => _host.SendAsync<ItemView?>(new GetItem(Guid.CreateVersion7(), TryWrite: true), Actor.Principal(_reader), Ct));
        Assert.True(error is VietstarException or InvalidOperationException, error.GetType().FullName);
        Assert.Equal(0, await _host.CountAsync("test_items"));
    }

    [Fact]
    public async Task Query_is_authorized()
    {
        var error = await Assert.ThrowsAsync<VietstarException>(() => _host.SendAsync<ItemView?>(new GetItem(Guid.CreateVersion7()), Actor.Principal(PrincipalId.Generate()), Ct));
        Assert.Equal(ErrorCode.PermissionDenied, error.Code);
    }

    [Fact]
    public async Task Query_writes_no_receipt_audit_or_outbox()
    {
        await _host.SendAsync<ItemView?>(new GetItem(Guid.CreateVersion7()), Actor.Principal(_reader), Ct);
        Assert.Equal(0, await _host.CountAsync("command_idempotency"));
        Assert.Equal(0, await _host.CountAsync("audit_records"));
        Assert.Equal(0, await _host.CountAsync("outbox_events"));
    }
}
