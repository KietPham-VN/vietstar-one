using System.Reflection;
using FluentValidation;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Npgsql;
using Vietstar.Application;
using Vietstar.Database.Pipeline;
using Vietstar.SharedKernel;

namespace Vietstar.Database;

public static class DatabaseServiceCollectionExtensions
{
    /// <summary>
    /// The canonical behavior order: validation, then the command transaction or the query snapshot (a request
    /// is never both). The Mediator source generator only reads a literal array written inside the
    /// <c>AddMediator</c> call, so each composition root repeats this list there; tests resolve the registered
    /// behaviors and compare them with this one.
    /// </summary>
    public static readonly Type[] PipelineBehaviors =
    [
        typeof(ValidationBehavior<,>),
        typeof(CommandTransactionBehavior<,>),
        typeof(QueryBehavior<,>),
    ];

    /// <summary>Registers the data source, the scoped session and the pipeline services.</summary>
    public static IServiceCollection AddVietstarDatabase(this IServiceCollection services, DatabaseOptions options)
    {
        ArgumentNullException.ThrowIfNull(options);
        services.TryAddSingleton(_ => new NpgsqlDataSourceBuilder(options.ConnectionString()).Build());
        services.TryAddScoped<DatabaseSession>();
        services.TryAddScoped<RequestContext>();
        services.TryAddScoped<IRequestContext>(sp => sp.GetRequiredService<RequestContext>());
        services.TryAddScoped<AuditLog>();
        services.TryAddSingleton<IClock>(SystemClock.Instance);
        services.TryAddSingleton(typeof(IReceiptCodec<>), typeof(JsonReceiptCodec<>));
        services.AddModuleDbContext<Persistence.FoundationDbContext>();
        return services;
    }

    /// <summary>
    /// Registers a module's FluentValidation validators and request authorizers found in <paramref name="assembly"/>.
    /// Handlers are registered by the Mediator source generator.
    /// </summary>
    public static IServiceCollection AddApplicationModule(this IServiceCollection services, Assembly assembly)
    {
        services.AddValidatorsFromAssembly(assembly, ServiceLifetime.Scoped, includeInternalTypes: true);
        foreach (var type in assembly.GetTypes().Where(static t => t is { IsAbstract: false, IsGenericTypeDefinition: false }))
        {
            foreach (var contract in type.GetInterfaces()
                         .Where(static i => i.IsGenericType && i.GetGenericTypeDefinition() == typeof(IRequestAuthorizer<>)))
            {
                services.AddScoped(contract, type);
            }
        }
        return services;
    }
}
