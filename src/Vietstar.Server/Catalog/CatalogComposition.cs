using Vietstar.Catalog;
using Vietstar.Transport.Grpc.Catalog;

namespace Vietstar.Server.Catalog;

/// <summary>The catalog's services and endpoints: gRPC services, photographs, robots.txt and sitemaps.</summary>
internal static class CatalogComposition
{
    public static void AddCatalog(WebApplicationBuilder builder, ServerSettings settings)
    {
        builder.Services.AddSingleton(PublicSite.From(settings.PublicUrl, settings.Environment));
        builder.Services.AddCatalogModule(CatalogSettings.FromEnvironment());
        builder.Services.AddCatalogGrpc(LeadRateLimit.From(Database.Settings.Read));
    }

    public static void MapCatalog(WebApplication app)
    {
        app.UseCatalogGrpc();
        app.MapCatalogGrpc();
        MediaEndpoints.Map(app);
        WebsiteEndpoints.Map(app);
    }
}
