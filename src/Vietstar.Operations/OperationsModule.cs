using Microsoft.Extensions.DependencyInjection;
using Vietstar.Database;
using Vietstar.Operations.Persistence;

namespace Vietstar.Operations;

public static class OperationsModule
{
    /// <summary>
    /// Registers the module: its DbContext, validators and authorizers. Handlers are registered by each host's Mediator
    /// source generator.
    /// </summary>
    public static IServiceCollection AddOperationsModule(this IServiceCollection services)
    {
        services.AddModuleDbContext<OperationsDbContext>();
        services.AddApplicationModule(typeof(OperationsModule).Assembly);
        return services;
    }
}
