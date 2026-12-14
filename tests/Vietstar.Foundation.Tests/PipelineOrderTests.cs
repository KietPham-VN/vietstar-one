using Mediator;
using Microsoft.Extensions.DependencyInjection;
using Vietstar.Database;

namespace Vietstar.Foundation.Tests;

public sealed class PipelineOrderTests : IAsyncLifetime
{
    private PipelineHost _host = null!;

    public async ValueTask InitializeAsync() => _host = await PipelineHost.StartAsync(TestContext.Current.CancellationToken);

    public ValueTask DisposeAsync() => _host.DisposeAsync();

    [Fact]
    public void Commands_get_validation_then_the_transaction_behavior()
    {
        using var scope = _host.Services.CreateScope();
        var behaviors = scope.ServiceProvider.GetServices<IPipelineBehavior<CreateItem, ItemView>>()
            .Select(b => b.GetType().GetGenericTypeDefinition()).ToArray();
        Assert.Equal(DatabaseServiceCollectionExtensions.PipelineBehaviors.Where(t => t.Name != "QueryBehavior`2"), behaviors);
    }

    [Fact]
    public void Queries_get_validation_then_the_snapshot_behavior()
    {
        using var scope = _host.Services.CreateScope();
        var behaviors = scope.ServiceProvider.GetServices<IPipelineBehavior<GetItem, ItemView?>>()
            .Select(b => b.GetType().GetGenericTypeDefinition()).ToArray();
        Assert.Equal(DatabaseServiceCollectionExtensions.PipelineBehaviors.Where(t => t.Name != "CommandTransactionBehavior`2"), behaviors);
    }
}
