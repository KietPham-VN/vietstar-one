using Microsoft.Extensions.DependencyInjection;
using Vietstar.Database;
using Vietstar.Operations.Branches;
using Vietstar.Operations.Persistence;

namespace Vietstar.Operations;

public static class OperationsModule
{
    /// <summary>
    /// Registers the module: its DbContext, validators, authorizers and the registry of the Branch scope (ADR 0014).
    /// Handlers are registered by each host's Mediator source generator.
    /// </summary>
    public static IServiceCollection AddOperationsModule(this IServiceCollection services)
    {
        services.AddModuleDbContext<OperationsDbContext>();
        services.AddApplicationModule(typeof(OperationsModule).Assembly);
        services.AddSingleton<IScopeRegistry, BranchScopeRegistry>();
        return services;
    }
}
