using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Logging.Console;

namespace Vietstar.Hosting;

/// <summary>
/// Single-line UTC console logs for every host. Framework categories log warnings and above (request and
/// hosting chatter stays out); the application logs information. Standard <c>Logging__LogLevel__*</c>
/// configuration still overrides. Log messages never carry credentials, cookies, tokens or payloads,
/// and exceptions are written without their messages (<see cref="SafeConsoleFormatter"/>).
/// </summary>
public static class HostLogging
{
    public static ILoggingBuilder AddVietstarConsole(this ILoggingBuilder logging)
    {
        ArgumentNullException.ThrowIfNull(logging);
        logging.ClearProviders();
        logging.AddConsoleFormatter<SafeConsoleFormatter, ConsoleFormatterOptions>();
        logging.AddConsole(static o => o.FormatterName = SafeConsoleFormatter.FormatterName);
        logging.SetMinimumLevel(LogLevel.Information);
        logging.AddFilter("Microsoft", LogLevel.Warning);
        logging.AddFilter("System", LogLevel.Warning);
        logging.AddFilter("Grpc", LogLevel.Warning);
        logging.AddFilter("Microsoft.Hosting.Lifetime", LogLevel.Information);
        return logging;
    }
}
