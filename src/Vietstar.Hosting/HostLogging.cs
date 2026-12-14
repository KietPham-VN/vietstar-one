using Microsoft.Extensions.Logging;

namespace Vietstar.Hosting;

/// <summary>
/// Single-line UTC console logs for every host. Framework categories log warnings and above (request and
/// hosting chatter stays out); the application logs information. Standard <c>Logging__LogLevel__*</c>
/// configuration still overrides. Log messages never carry credentials, cookies, tokens or payloads.
/// </summary>
public static class HostLogging
{
    public static ILoggingBuilder AddVietstarConsole(this ILoggingBuilder logging)
    {
        ArgumentNullException.ThrowIfNull(logging);
        logging.ClearProviders();
        logging.AddSimpleConsole(o =>
        {
            o.SingleLine = true;
            o.TimestampFormat = "yyyy-MM-dd'T'HH:mm:ss.fff'Z' ";
            o.UseUtcTimestamp = true;
            o.IncludeScopes = true;
        });
        logging.SetMinimumLevel(LogLevel.Information);
        logging.AddFilter("Microsoft", LogLevel.Warning);
        logging.AddFilter("System", LogLevel.Warning);
        logging.AddFilter("Grpc", LogLevel.Warning);
        logging.AddFilter("Microsoft.Hosting.Lifetime", LogLevel.Information);
        return logging;
    }
}
