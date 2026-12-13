using Vietstar.Server.Catalog;

namespace Vietstar.Server.Composition;

/// <summary>
/// Where modules plug into the server: services (DbContexts, validators, authorizers, module services) and
/// endpoints (gRPC services, HTTP endpoints). Each module adds one line to each method.
/// </summary>
internal static class ModuleComposition
{
    public static void AddModules(WebApplicationBuilder builder, ServerSettings settings)
    {
        ArgumentNullException.ThrowIfNull(builder);
        ArgumentNullException.ThrowIfNull(settings);
        CatalogComposition.AddCatalog(builder, settings);
    }

    public static void MapModules(WebApplication app, ServerSettings settings)
    {
        ArgumentNullException.ThrowIfNull(app);
        ArgumentNullException.ThrowIfNull(settings);
        CatalogComposition.MapCatalog(app);
    }
}
