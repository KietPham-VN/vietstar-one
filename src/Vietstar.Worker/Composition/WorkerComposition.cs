using Microsoft.Extensions.DependencyInjection;
using Vietstar.Catalog;
using Vietstar.Database;
using Vietstar.Identity;
using Vietstar.Identity.Maintenance;
using Vietstar.Identity.Sessions;
using Vietstar.Outbox;

namespace Vietstar.Worker.Composition;

/// <summary>
/// The one place modules register their outbox consumers (<c>IOutboxConsumer</c>) and housekeeping tasks
/// (<c>IHousekeepingTask</c>) with the worker. Changing the set of consumers changes the shared registry:
/// deploy with <c>vietstar-worker --adopt-registry --confirm</c> after stopping the previous workers.
/// </summary>
internal static class WorkerComposition
{
    public static IServiceCollection AddModules(this IServiceCollection services, WorkerSettings settings)
    {
        ArgumentNullException.ThrowIfNull(settings);
        // Housekeeping runs identity and catalog maintenance commands through the shared command pipeline.
        services.AddVietstarDatabase(settings.Database);
        services.AddMediator(options =>
        {
            options.ServiceLifetime = ServiceLifetime.Scoped;
            options.Assemblies = [typeof(IdentityModule), typeof(CatalogModule)];
            // Literal array: the Mediator source generator reads it from the syntax. Its order is checked
            // against DatabaseServiceCollectionExtensions.PipelineBehaviors by the host tests.
            options.PipelineBehaviors =
            [
                typeof(Vietstar.Database.Pipeline.ValidationBehavior<,>),
                typeof(Vietstar.Database.Pipeline.CommandTransactionBehavior<,>),
                typeof(Vietstar.Database.Pipeline.QueryBehavior<,>),
            ];
        });
        services.AddIdentityModule(new SessionOptions());
        if (settings.Keycloak is { } keycloak)
        {
            services.AddIdentityProvisioning(keycloak);
        }
        services.AddCatalogMaintenance();
        services.AddSingleton<IHousekeepingTask, IdentityHousekeeping>();
        services.AddSingleton<IHousekeepingTask, CatalogHousekeeping>();
        return services;
    }
}
