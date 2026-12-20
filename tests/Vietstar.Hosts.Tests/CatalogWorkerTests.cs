using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging.Abstractions;
using Vietstar.Database;
using Vietstar.Outbox;
using Vietstar.Worker;
using Vietstar.Worker.Composition;

namespace Vietstar.Hosts.Tests;

/// <summary>The worker deletes expired website leads with the catalog's maintenance commands, without the media store.</summary>
[Collection("environment")]
public sealed class CatalogWorkerTests
{
    private static readonly WorkerSettings Settings = new(
        new DatabaseOptions { Url = "postgres://nobody@127.0.0.1:1/none" }, new OutboxWorkerOptions(), TimeSpan.FromMinutes(5), TimeSpan.FromHours(168), null);

    [Fact]
    public void Worker_composes_lead_expiry_without_storage_settings()
    {
        // No VIETSTAR_S3_* settings: the worker composes the catalog's maintenance commands only, and the container
        // validates (as it does in Development) even though the catalog's photograph handlers are generated too.
        ServerCompositionTests.WithEnvironment(new()
        {
            ["VIETSTAR_S3_ENDPOINT"] = null,
            ["VIETSTAR_S3_BUCKET"] = null,
            ["VIETSTAR_S3_ACCESS_KEY_ID"] = null,
            ["VIETSTAR_S3_SECRET_ACCESS_KEY"] = null,
        }, () =>
        {
            var services = new ServiceCollection().AddModules(Settings).AddLogging();
            services.AddSingleton<IHostApplicationLifetime, Lifetime>();
            Assert.Contains(services, d => d.ServiceType == typeof(IHousekeepingTask) && d.ImplementationType == typeof(CatalogHousekeeping));
            using var provider = services.BuildServiceProvider(new ServiceProviderOptions { ValidateOnBuild = true, ValidateScopes = true });
            Assert.Contains(provider.GetServices<IHousekeepingTask>(), t => t.Name == "catalog-leads");
        });
    }

    [Fact]
    public async Task A_pass_drains_full_batches_until_a_short_one()
    {
        var sizes = new Queue<long>([3, 3, 3, 1]);
        var calls = 0;
        var task = new CatalogHousekeeping(batch =>
        {
            calls++;
            Assert.Equal(3, batch);
            return Task.FromResult(sizes.Dequeue());
        }, new Lifetime(), NullLogger<CatalogHousekeeping>.Instance)
        { Batch = 3 };

        Assert.Equal(10, await task.RunAsync(CancellationToken.None));
        Assert.Equal(4, calls);
        Assert.Equal("catalog-leads", task.Name);
    }

    [Fact]
    public async Task Shutdown_stops_a_pass_between_batches_never_inside_one()
    {
        var lifetime = new Lifetime();
        var completed = 0;
        var task = new CatalogHousekeeping(async batch =>
        {
            // The batch in progress when shutdown begins still finishes (its transaction commits whole).
            if (completed == 1)
            {
                lifetime.Stop();
            }
            await Task.Yield();
            completed++;
            return batch;
        }, lifetime, NullLogger<CatalogHousekeeping>.Instance)
        { Batch = 5 };

        Assert.Equal(10, await task.RunAsync(CancellationToken.None));
        Assert.Equal(2, completed);
    }

    private sealed class Lifetime : IHostApplicationLifetime, IDisposable
    {
        private readonly CancellationTokenSource _stopping = new();

        public CancellationToken ApplicationStarted => CancellationToken.None;
        public CancellationToken ApplicationStopping => _stopping.Token;
        public CancellationToken ApplicationStopped => CancellationToken.None;

        public void StopApplication() => Stop();

        public void Stop() => _stopping.Cancel();

        public void Dispose() => _stopping.Dispose();
    }
}
