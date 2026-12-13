using System.Globalization;
using System.Net;
using Vietstar.Database;

namespace Vietstar.Hosting;

public enum HostEnvironment
{
    Development,
    Production,
}

/// <summary>
/// Typed readers over <see cref="Settings"/> with the legacy rules: every value may come from <c>NAME</c> or from
/// the file named by <c>NAME_FILE</c>; invalid values stop the process with a message naming only the variable.
/// </summary>
public static class HostSettings
{
    public static HostEnvironment Environment() => Settings.Read("VIETSTAR_ENVIRONMENT") switch
    {
        null or "development" => HostEnvironment.Development,
        "production" => HostEnvironment.Production,
        _ => throw new InvalidOperationException("VIETSTAR_ENVIRONMENT must be development or production"),
    };

    public static bool Switch(string name) => Settings.Read(name) switch
    {
        null or "0" => false,
        "1" => true,
        _ => throw new InvalidOperationException($"{name} must be 0 or 1"),
    };

    public static int Number(string name, int defaultValue, int minimum = int.MinValue, int maximum = int.MaxValue)
    {
        var value = Settings.Read(name);
        if (value is null)
        {
            return defaultValue;
        }
        return int.TryParse(value, NumberStyles.None, CultureInfo.InvariantCulture, out var number) && number >= minimum && number <= maximum
            ? number
            : throw new InvalidOperationException($"{name} must be a number between {minimum} and {maximum}");
    }

    /// <summary>A listen address <c>host:port</c>; loopback on <paramref name="defaultPort"/> when unset.</summary>
    public static IPEndPoint Address(string name, int defaultPort)
    {
        var value = Settings.Read(name);
        if (value is null)
        {
            return new IPEndPoint(IPAddress.Loopback, defaultPort);
        }
        return IPEndPoint.TryParse(value, out var endpoint) && endpoint.Port != 0
            ? endpoint
            : throw new InvalidOperationException($"Invalid {name}: expected address:port");
    }

    public static IReadOnlyList<string> List(string name) =>
        (Settings.Read(name) ?? string.Empty).Split(',', StringSplitOptions.TrimEntries | StringSplitOptions.RemoveEmptyEntries);
}
