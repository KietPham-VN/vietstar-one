using Vietstar.Hosting;
using Vietstar.Server.Identity;
using Vietstar.Transport.Grpc.Identity;

namespace Vietstar.Server.Composition;

/// <summary>
/// Registers and maps the business modules. Runs only when a database is configured. One line per module.
/// </summary>
internal static class ModuleComposition
{
    public static void AddModules(WebApplicationBuilder builder, ServerSettings settings)
    {
        ArgumentNullException.ThrowIfNull(builder);
        ArgumentNullException.ThrowIfNull(settings);
        builder.Services.AddIdentityServer(settings.Environment == HostEnvironment.Production);
    }

    public static void MapModules(WebApplication app, ServerSettings settings)
    {
        ArgumentNullException.ThrowIfNull(app);
        ArgumentNullException.ThrowIfNull(settings);
        app.MapIdentityGrpc();
        app.MapIdentityEndpoints();
    }
}
