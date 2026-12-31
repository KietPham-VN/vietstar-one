using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Vietstar.Catalog.Domain;
using Vietstar.Catalog.Media;
using Vietstar.Catalog.Persistence;
using Vietstar.Database;

namespace Vietstar.Catalog;

/// <summary>
/// Catalog settings, read and validated once at start-up with the legacy names: photographs live in an
/// S3-compatible bucket (Garage locally); every value may come from <c>NAME</c> or <c>NAME_FILE</c>. Invalid or
/// partial settings stop the server; error messages name variables, never values.
/// </summary>
public sealed record CatalogSettings(S3Settings Storage, bool MediaSweep, ImageJobOptions ImageJobs, LeadPolicy? Leads = null)
{
    public static CatalogSettings FromEnvironment()
    {
        var (endpoint, _) = S3Settings.ParseEndpoint(Required("VIETSTAR_S3_ENDPOINT"));
        var storage = new S3Settings(
            endpoint,
            Settings.Read("VIETSTAR_S3_REGION") ?? "garage",
            Required("VIETSTAR_S3_BUCKET"),
            Required("VIETSTAR_S3_ACCESS_KEY_ID"),
            Required("VIETSTAR_S3_SECRET_ACCESS_KEY"));
        var sweep = Settings.Read("VIETSTAR_MEDIA_SWEEP") switch
        {
            null or "0" => false,
            "1" => true,
            _ => throw new InvalidOperationException("VIETSTAR_MEDIA_SWEEP must be 0 or 1"),
        };
        return new CatalogSettings(storage, sweep, new ImageJobOptions(), LeadPolicy.From(Settings.Read));
    }

    private static string Required(string name) =>
        Settings.Read(name) ?? throw new InvalidOperationException($"{name} is required for catalog photographs; run `task infra:up` locally");
}

public static class CatalogModule
{
    /// <summary>
    /// Registers the catalog: its DbContext, validators and authorizers, object storage, photograph processing and
    /// operations, and the orphan sweep when enabled. Handlers are registered by each host's Mediator generator.
    /// </summary>
    public static IServiceCollection AddCatalogModule(this IServiceCollection services, CatalogSettings settings)
    {
        ArgumentNullException.ThrowIfNull(settings);
        services.AddModuleDbContext<CatalogDbContext>();
        services.AddApplicationModule(typeof(CatalogModule).Assembly);
        services.TryAddSingleton(settings.Leads ?? LeadPolicy.Default);
        services.TryAddSingleton(settings.Storage);
        services.TryAddSingleton<IMediaStore, S3MediaStore>();
        services.TryAddSingleton(settings.ImageJobs);
        services.TryAddSingleton<ImageJobs>();
        services.TryAddSingleton<UploadIntents>();
        services.TryAddSingleton<MediaSweep>();
        services.TryAddSingleton<WebpBackfill>();
        services.TryAddScoped<ProductImages>();
        if (settings.MediaSweep)
        {
            services.AddHostedService<MediaSweepService>();
        }
        return services;
    }

    /// <summary>
    /// Registers what the worker's catalog housekeeping needs, and nothing that needs object storage: the DbContext,
    /// validators and authorizers. Catalog requests that use photographs cannot run in such a host.
    /// </summary>
    public static IServiceCollection AddCatalogMaintenance(this IServiceCollection services)
    {
        services.AddModuleDbContext<CatalogDbContext>();
        services.AddApplicationModule(typeof(CatalogModule).Assembly);
        services.TryAddSingleton(LeadPolicy.Default);
        return services;
    }
}
