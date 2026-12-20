using Mediator;
using Microsoft.Extensions.DependencyInjection;
using Vietstar.Application;
using Vietstar.Catalog.Features;
using Vietstar.Catalog.Features.ExpireLeads;

namespace Vietstar.Catalog.Maintenance;

/// <summary>
/// Catalog housekeeping for the worker. Each call runs as the catalog maintenance principal through the command
/// pipeline, in its own scope and transaction; none is reachable over the network.
/// </summary>
public static class CatalogMaintenance
{
    /// <summary>Deletes one batch of expired leads and returns how many it deleted.</summary>
    public static async Task<long> ExpireLeadsAsync(IServiceProvider services, int batch, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(services);
        await using var scope = services.CreateAsyncScope();
        scope.ServiceProvider.GetRequiredService<RequestContext>().Set(CatalogAccess.MaintenanceContext());
        return await scope.ServiceProvider.GetRequiredService<ISender>().Send(new ExpireLeads(batch), cancellationToken).ConfigureAwait(false);
    }
}
