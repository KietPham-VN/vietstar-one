using Microsoft.Extensions.DependencyInjection;

namespace Vietstar.Worker.Composition;

/// <summary>
/// The one place modules register their outbox consumers (<c>IOutboxConsumer</c>) and housekeeping tasks
/// (<c>IHousekeepingTask</c>) with the worker. Changing the set of consumers changes the shared registry:
/// deploy with <c>vietstar-worker --adopt-registry --confirm</c> after stopping the previous workers.
/// </summary>
internal static class WorkerComposition
{
    public static IServiceCollection AddModules(this IServiceCollection services) => services;
}
