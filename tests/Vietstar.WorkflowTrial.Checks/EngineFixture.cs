using Vietstar.WorkflowTrial.Checks.Support;
using Xunit.Sdk;
using Xunit.v3;

[assembly: Parallelization(Mode = ParallelMode.None)]

namespace Vietstar.WorkflowTrial.Checks;

/// <summary>The engine most checks share, with the short waits of <see cref="TrialTimings.Checks"/>.</summary>
public sealed class EngineFixture : IAsyncLifetime
{
    public const int MemoryMiB = 768;

    public FlowableServer Server { get; private set; } = null!;

    public async ValueTask InitializeAsync() =>
        Server = await FlowableServer.StartAsync(new(FlowableServer.Image, MemoryMiB, TrialTimings.Checks), TestContext.Current.CancellationToken);

    public async ValueTask DisposeAsync()
    {
        if (Server is not null)
        {
            await Server.DisposeAsync();
        }
    }
}

[CollectionDefinition(Name)]
public sealed class SharedEngine : ICollectionFixture<EngineFixture>
{
    public const string Name = "engine";
}
