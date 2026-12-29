using System.Globalization;
using System.Net;
using Vietstar.Database;
using Vietstar.Hosting;
using Vietstar.Transport.Grpc;

namespace Vietstar.Server;

/// <summary>Every server setting, read and validated once at start-up. Names and defaults follow the legacy server.</summary>
public sealed record ServerSettings(
    HostEnvironment Environment,
    IPEndPoint GrpcAddress,
    IPEndPoint HttpAddress,
    bool Reflection,
    WebSecurity WebSecurity,
    DatabaseOptions? Database,
    string? PublicUrl)
{
    /// <summary>Whether browsers may report Core Web Vitals and failed calls (<see cref="ClientMetrics"/>); off unless asked for.</summary>
    public bool BrowserMetrics { get; init; }

    public static ServerSettings FromEnvironment()
    {
        var environment = HostSettings.Environment();
        var reflection = HostSettings.Switch("VIETSTAR_GRPC_REFLECTION");
        if (reflection && environment == HostEnvironment.Production)
        {
            throw new InvalidOperationException("VIETSTAR_GRPC_REFLECTION=1 is refused when VIETSTAR_ENVIRONMENT=production");
        }
        var grpc = HostSettings.Address("VIETSTAR_GRPC_ADDR", 50051);
        if (reflection && !IPAddress.IsLoopback(grpc.Address))
        {
            throw new InvalidOperationException("gRPC reflection requires a loopback listener");
        }
        var http = HostSettings.Address("VIETSTAR_HTTP_ADDR", 8000);

        var cookie = HostSettings.Switch("VIETSTAR_INSECURE_DEV_COOKIES") ? CookieMode.InsecureLoopbackDevelopment : CookieMode.Secure;
        var web = WebSecurityFromEnvironment(environment, grpc, cookie);
        if (cookie == CookieMode.InsecureLoopbackDevelopment && (!IPAddress.IsLoopback(grpc.Address) || !IPAddress.IsLoopback(http.Address)))
        {
            throw new InvalidOperationException("insecure development cookies require a loopback listener");
        }

        var url = Settings.Read("DATABASE_URL");
        var database = url is null ? null : new DatabaseOptions
        {
            Url = url,
            MaxPoolSize = HostSettings.Number("VIETSTAR_DATABASE_POOL_SIZE", 16, 1, 256),
            // A page asks for about four things at once. Without these, its first requests after five quiet minutes
            // each open a connection and prepare their statements again.
            MinPoolSize = 4,
            ApplicationName = "vietstar-server",
        };
        return new ServerSettings(environment, grpc, http, reflection, web, database, Settings.Read("VIETSTAR_PUBLIC_URL"))
        {
            BrowserMetrics = BrowserSample() > 0,
        };
    }

    /// <summary>
    /// The share of page views that measure themselves. The web renderer reads the same setting and tells the pages;
    /// the server only needs to know whether it is more than none.
    /// </summary>
    private static double BrowserSample()
    {
        const string Name = "VIETSTAR_BROWSER_TELEMETRY_SAMPLE";
        if (Settings.Read(Name) is not { } value)
        {
            return 0;
        }
        return double.TryParse(value, NumberStyles.AllowDecimalPoint, CultureInfo.InvariantCulture, out var share) && share is >= 0 and <= 1
            ? share
            : throw new InvalidOperationException($"{Name} must be a number between 0 and 1");
    }

    private static WebSecurity WebSecurityFromEnvironment(HostEnvironment environment, IPEndPoint grpc, CookieMode cookie)
    {
        var origins = HostSettings.List("VIETSTAR_TRUSTED_ORIGINS");
        if (origins.Count == 0 && environment == HostEnvironment.Production)
        {
            throw new InvalidOperationException("VIETSTAR_TRUSTED_ORIGINS is required when VIETSTAR_ENVIRONMENT=production");
        }
        if (origins.Count == 0 && !IPAddress.IsLoopback(grpc.Address))
        {
            throw new InvalidOperationException("VIETSTAR_TRUSTED_ORIGINS is required when gRPC listens beyond loopback");
        }
        // Production must declare its reverse proxies (or `none`), or every client would share one throttle source.
        var proxies = Settings.Read("VIETSTAR_TRUSTED_PROXIES");
        if (proxies is null && environment == HostEnvironment.Production)
        {
            throw new InvalidOperationException(
                "VIETSTAR_TRUSTED_PROXIES is required when VIETSTAR_ENVIRONMENT=production; list the reverse proxy CIDRs, or `none` when clients connect directly");
        }
        var web = new WebSecurity(
            // The Angular development server (`task dev:web`), which proxies the API with the browser's Origin.
            origins.Count > 0 ? origins : ["http://localhost:4200", "http://127.0.0.1:4200"],
            cookie,
            proxies == "none" ? [] : TrustedProxies.Parse(HostSettings.List("VIETSTAR_TRUSTED_PROXIES")));
        if (environment == HostEnvironment.Production)
        {
            web.RequireProduction();
        }
        return web;
    }
}
