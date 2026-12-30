using System.Diagnostics.Metrics;
using System.Reflection;
using System.Text.Json;
using System.Threading.RateLimiting;
using Vietstar.Transport.Grpc;

namespace Vietstar.Server;

/// <summary>
/// What every report of a browser passes first. The endpoints are anonymous (the website fails for visitors too), so
/// they accept only the site's own Origin, small bodies and a fixed number of reports a minute for the whole server.
/// Nothing about the caller is read, its address included. Each endpoint has a gate, and so a budget, of its own.
/// </summary>
internal sealed class ClientReportGate : IDisposable
{
    internal const string MeterName = "Vietstar.Server";
    internal const int MaxBodyBytes = 4 * 1024;

    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);

    /// <summary>The label this server was built with (sha-&lt;commit&gt;); the web image of the same release has the same one.</summary>
    internal static readonly string OwnRelease =
        (typeof(ClientReportGate).Assembly.GetCustomAttribute<AssemblyInformationalVersionAttribute>()?.InformationalVersion ?? "unknown").Split('+')[0];

    private readonly string _name;
    private readonly WebSecurity _web;
    private readonly Counter<long> _refused;
    private readonly FixedWindowRateLimiter _budget;

    public ClientReportGate(string name, int perMinute, WebSecurity web, Meter meter)
    {
        _name = name;
        _web = web;
        _refused = meter.CreateCounter<long>("vietstar.client.reports.refused", "{report}", "Reports of browsers that were not read.");
        _budget = new FixedWindowRateLimiter(new FixedWindowRateLimiterOptions { PermitLimit = perMinute, Window = TimeSpan.FromMinutes(1) });
    }

    public void Dispose() => _budget.Dispose();

    /// <summary>The report, when it was accepted, and the answer to the browser.</summary>
    public async Task<(TReport? Report, IResult Answer)> ReadAsync<TReport>(HttpContext context)
        where TReport : class
    {
        if (!_web.IsTrustedOrigin(context.Request.Headers.Origin))
        {
            return (null, Results.StatusCode(StatusCodes.Status403Forbidden));
        }
        using var lease = _budget.AttemptAcquire();
        if (!lease.IsAcquired)
        {
            Refuse("budget");
            return (null, Results.StatusCode(StatusCodes.Status429TooManyRequests));
        }
        // Read to one byte past the limit, whatever length the request declares.
        var buffer = new byte[MaxBodyBytes + 1];
        var length = await context.Request.Body.ReadAtLeastAsync(buffer, buffer.Length, throwOnEndOfStream: false, context.RequestAborted).ConfigureAwait(false);
        TReport? report = null;
        if (length is > 0 and <= MaxBodyBytes)
        {
            try
            {
                report = JsonSerializer.Deserialize<TReport>(buffer.AsSpan(0, length), Json);
            }
            catch (JsonException)
            {
                // Refused below, as an empty report is.
            }
        }
        if (report is null)
        {
            Refuse("invalid");
            return (null, Results.BadRequest());
        }
        return (report, Results.NoContent());
    }

    /// <summary>
    /// Whether the page came from this server's release. The browser's own text is never repeated: a page that was open
    /// during a deployment is <c>other</c>, and its frames name the build.
    /// </summary>
    internal static string ReleaseLabel(string? release)
    {
        if (string.IsNullOrEmpty(release))
        {
            return "unknown";
        }
        return string.Equals(release, OwnRelease, StringComparison.Ordinal) ? "current" : "other";
    }

    /// <summary>
    /// The refusals at 0. Prometheus' <c>increase</c> does not see the first event of a series that begins with it.
    /// </summary>
    public void Announce()
    {
        Refuse("budget", 0);
        Refuse("invalid", 0);
    }

    private void Refuse(string reason, int count = 1) => _refused.Add(count, new("path", _name), new("reason", reason));
}
