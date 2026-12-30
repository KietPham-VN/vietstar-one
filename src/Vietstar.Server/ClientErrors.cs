using System.Collections.Frozen;
using System.Diagnostics.Metrics;
using System.Text.RegularExpressions;
using Vietstar.Transport.Grpc;

namespace Vietstar.Server;

/// <summary>
/// An unhandled error of the Angular application as the browser reports it: the error's class, its code, the route
/// pattern of the page, the positions in the build's own files, whether it is a script that did not load, and the
/// release of the page. There is no field for free text.
/// </summary>
internal sealed record ClientErrorReport(string? Name, string? Code, string? Route, string?[]? Frames, string? Kind, string? Release);

/// <summary>
/// Receives the browser's unhandled errors and writes each as one log line and one count. It trusts nothing: behind
/// the <see cref="ClientReportGate"/> only values of a known shape are kept. Whatever else a caller sends is dropped,
/// not cleaned, so the log line cannot hold what somebody typed; a forger chooses at most the eight characters of a
/// build file's name and the numbers after it. It works without the monitoring stack: the line goes to the server's
/// own log.
/// </summary>
internal sealed partial class ClientErrors : IDisposable
{
    public const string Path = "/api/client-errors";
    internal const int PerMinute = 60;
    internal const int MaxFrames = 10;

    private readonly ILogger<ClientErrors> _logger;
    private readonly Counter<long> _errors;
    private readonly ClientReportGate _gate;

    public ClientErrors(ServerSettings settings, WebSecurity web, IMeterFactory meters, ILogger<ClientErrors> logger)
    {
        _logger = logger;
        // The factory owns the meter and disposes it with the host.
#pragma warning disable CA2000
        var meter = meters.Create(ClientReportGate.MeterName);
#pragma warning restore CA2000
        _errors = meter.CreateCounter<long>("vietstar.client.errors", "{error}", "Unhandled errors browsers reported.");
        // A dashboard has to tell "switched off" from "nobody came"; this endpoint is the one that always exists.
        var enabled = settings.BrowserMetrics ? 1 : 0;
        meter.CreateObservableGauge("vietstar.client.metrics.enabled", () => enabled, description: "1 where browsers may report what they measured.");
        _gate = new ClientReportGate("errors", PerMinute, web, meter);
    }

    public void Dispose() => _gate.Dispose();

    /// <summary>Every series at 0 (see <see cref="ClientReportGate.Announce"/>), or the alert would miss one error for each kind and release.</summary>
    public void Announce()
    {
        _gate.Announce();
        foreach (var kind in Kinds)
        {
            foreach (var release in (string[])["current", "other", "unknown"])
            {
                _errors.Add(0, new("kind", kind), new("release", release));
            }
        }
    }

    public async Task<IResult> HandleAsync(HttpContext context)
    {
        var (report, answer) = await _gate.ReadAsync<ClientErrorReport>(context).ConfigureAwait(false);
        if (report is null)
        {
            return answer;
        }
        var kind = report.Kind == "chunk" ? "chunk" : "error";
        var release = ClientReportGate.ReleaseLabel(report.Release);
        _errors.Add(1, new("kind", kind), new("release", release));
        LogClientError(
            report.Name is { } name && Names.Contains(name) ? name : "Other",
            report.Code is { } code && Code().IsMatch(code) ? code : "-",
            ClientRoutes.Mask(report.Route),
            Frames(report.Frames),
            kind,
            release == "current" ? ClientReportGate.OwnRelease : release);
        return answer;
    }

    private static string Frames(string?[]? frames)
    {
        var known = (frames ?? []).Where(static f => f is not null && Frame().IsMatch(f)).Take(MaxFrames).ToArray();
        return known.Length == 0 ? "-" : string.Join(' ', known);
    }

    private static readonly string[] Kinds = ["error", "chunk"];

    private static readonly FrozenSet<string> Names = FrozenSet.ToFrozenSet(
    [
        "Error", "TypeError", "RangeError", "ReferenceError", "SyntaxError", "URIError", "EvalError", "AggregateError", "NonError",
        "AbortError", "DataCloneError", "InvalidStateError", "NetworkError", "NotAllowedError", "NotFoundError", "NotSupportedError",
        "QuotaExceededError", "SecurityError", "TimeoutError", "ConnectError", "HttpErrorResponse",
    ], StringComparer.Ordinal);

    // Angular's error numbers (NG0100) and the gRPC status of a failed call (RPC14).
    [GeneratedRegex(@"\A(?:NG0[0-9]{2,5}|RPC[0-9]{1,2})\z", RegexOptions.CultureInvariant)]
    private static partial Regex Code();

    // main-Q4FBSTRU.js:1:2345, the names the Angular build gives its files.
    [GeneratedRegex(@"\A(?:main|polyfills|chunk)-[A-Za-z0-9_-]{8}\.js:[0-9]{1,7}:[0-9]{1,7}\z", RegexOptions.CultureInvariant)]
    private static partial Regex Frame();

    [LoggerMessage(Level = LogLevel.Error, Message = "browser error {Name} code {Code} at {Page} frames {Frames} kind {Kind} release {Release}")]
    private partial void LogClientError(string name, string code, string page, string frames, string kind, string release);
}
