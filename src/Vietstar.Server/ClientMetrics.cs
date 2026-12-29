using System.Collections.Frozen;
using System.Diagnostics.Metrics;
using Grpc.AspNetCore.Server;
using Vietstar.SharedKernel;
using Vietstar.Transport.Grpc;

namespace Vietstar.Server;

/// <summary>One of the page's Core Web Vitals (LCP and INP in milliseconds, CLS as its score) and the route it was measured on.</summary>
internal sealed record ClientVital(string? Name, double? Value, string? Route);

/// <summary>A call the browser saw fail: the gRPC method, its status and the request ID the server had given it, if it got that far.</summary>
internal sealed record ClientCall(string? Method, string? Status, string? RequestId);

/// <summary>What a page measured. There is no field for free text, an address or a person.</summary>
internal sealed record ClientMetricsReport(string? Release, string? Device, ClientVital?[]? Vitals, ClientCall?[]? Calls);

/// <summary>
/// Turns what real page views measured into the server's own instruments, so it travels the server's telemetry
/// pipeline (vietstar-docs:monitoring). Mapped only when <c>VIETSTAR_BROWSER_TELEMETRY_SAMPLE</c> switches it on. As
/// with <see cref="ClientErrors"/> the caller may be anybody: a label is a value from a closed list or a fixed word,
/// a number is in range or dropped.
/// </summary>
internal sealed partial class ClientMetrics : IDisposable
{
    public const string Path = "/api/client-metrics";
    internal const int PerMinute = 120;
    internal const int MaxVitals = 3;
    internal const int MaxCalls = 5;
    private const double MaxMilliseconds = 60_000;
    private const double MaxShift = 10;

    private static readonly FrozenSet<string> Devices = FrozenSet.ToFrozenSet(["mobile", "tablet", "desktop"], StringComparer.Ordinal);

    // The server's faults, as the alert HighErrorRate counts them. A refusal or invalid input is an answer, not a failure.
    private static readonly FrozenSet<string> Failures =
        FrozenSet.ToFrozenSet(["Internal", "Unknown", "Unavailable", "DataLoss", "DeadlineExceeded"], StringComparer.Ordinal);

    private readonly ILogger<ClientMetrics> _logger;
    private readonly Lazy<FrozenSet<string>> _methods;
    private readonly Histogram<double> _paint;
    private readonly Histogram<double> _interaction;
    private readonly Histogram<double> _shift;
    private readonly Counter<long> _failures;
    private readonly ClientReportGate _gate;

    public ClientMetrics(WebSecurity web, IMeterFactory meters, EndpointDataSource endpoints, ILogger<ClientMetrics> logger)
    {
        _logger = logger;
        // Read at the first report: every endpoint is mapped by then.
        _methods = new(() => endpoints.Endpoints
            .Select(static endpoint => endpoint.Metadata.GetMetadata<GrpcMethodMetadata>()?.Method)
            .Where(static method => method?.ServiceName.StartsWith("vietstar.", StringComparison.Ordinal) == true)
            .Select(static method => $"{method!.ServiceName}/{method.Name}")
            .ToFrozenSet(StringComparer.Ordinal));
        // The factory owns the meter and disposes it with the host.
#pragma warning disable CA2000
        var meter = meters.Create(ClientReportGate.MeterName);
#pragma warning restore CA2000
        // The published limits of "good" and "poor" are bounds, so a share of good page views is exact.
        _paint = Vital(meter, "lcp", "s", "Largest Contentful Paint of real page views.", [0.5, 1, 1.5, 2, 2.5, 3, 4, 6, 10, 20]);
        _interaction = Vital(meter, "inp", "s", "Interaction to Next Paint of real page views.", [0.025, 0.05, 0.1, 0.15, 0.2, 0.3, 0.5, 1, 2, 5]);
        _shift = Vital(meter, "cls", null, "Cumulative Layout Shift of real page views.", [0.01, 0.025, 0.05, 0.1, 0.15, 0.25, 0.5, 1]);
        _failures = meter.CreateCounter<long>("vietstar.client.rpc.failures", "{call}", "Calls browsers saw fail, those that never reached the server included.");
        _gate = new ClientReportGate("metrics", PerMinute, web, meter);
    }

    private static Histogram<double> Vital(Meter meter, string name, string? unit, string description, double[] bounds) =>
        meter.CreateHistogram($"vietstar.client.{name}", unit, description, advice: new InstrumentAdvice<double> { HistogramBucketBoundaries = bounds });

    public void Dispose() => _gate.Dispose();

    public void Announce() => _gate.Announce();

    public async Task<IResult> HandleAsync(HttpContext context)
    {
        var (report, answer) = await _gate.ReadAsync<ClientMetricsReport>(context).ConfigureAwait(false);
        if (report is null)
        {
            return answer;
        }
        var device = report.Device is { } known && Devices.Contains(known) ? known : "unknown";
        foreach (var vital in (report.Vitals ?? []).OfType<ClientVital>().Take(MaxVitals))
        {
            Record(vital, device);
        }
        var release = ClientReportGate.ReleaseLabel(report.Release);
        foreach (var call in (report.Calls ?? []).OfType<ClientCall>().Take(MaxCalls))
        {
            Record(call, release == "current" ? ClientReportGate.OwnRelease : release);
        }
        return answer;
    }

    private void Record(ClientVital vital, string device)
    {
        var (instrument, limit, unit) = vital.Name switch
        {
            "LCP" => (_paint, MaxMilliseconds, 1000d),
            "INP" => (_interaction, MaxMilliseconds, 1000d),
            "CLS" => (_shift, MaxShift, 1d),
            _ => (null, 0d, 1d),
        };
        // A comparison with NaN is false, so it is dropped as well.
        if (vital.Value is { } value && value >= 0 && value <= limit)
        {
            instrument?.Record(value / unit, new("route", ClientRoutes.Label(vital.Route)), new("device", device));
        }
    }

    private void Record(ClientCall call, string release)
    {
        if (call.Status is not { } status || !Failures.Contains(status))
        {
            return;
        }
        var method = call.Method is { } name && _methods.Value.Contains(name) ? name : "unknown";
        _failures.Add(1, new("rpc.method", method), new("rpc.grpc.status_code", status));
        var requestId = Guid.TryParseExact(call.RequestId, "D", out var id) && UuidV7.IsValid(id) ? id.ToString() : "-";
        LogFailedCall(method, status, requestId, release);
    }

    [LoggerMessage(Level = LogLevel.Warning, Message = "browser call failed {Method} {Status} id {RequestId} release {Release}")]
    private partial void LogFailedCall(string method, string status, string requestId, string release);
}
