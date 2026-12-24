using Npgsql;
using Vietstar.Database;

namespace Vietstar.Server;

/// <summary>
/// Builds every module's EF Core model before the server listens, so that the first request of a module does not wait
/// for it. The unopened connection only satisfies the factory: nothing reaches the database.
/// </summary>
internal sealed class ModelWarmUp(IEnumerable<IModuleDbContextFactory> factories) : IHostedService
{
    public async Task StartAsync(CancellationToken cancellationToken)
    {
        await using var connection = new NpgsqlConnection();
        foreach (var factory in factories)
        {
            await using var context = factory.Create(connection);
            _ = context.Model;
        }
    }

    public Task StopAsync(CancellationToken cancellationToken) => Task.CompletedTask;
}
