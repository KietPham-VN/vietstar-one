using System.Diagnostics;
using System.Diagnostics.Metrics;
using System.Globalization;
using Grpc.AspNetCore.Server;
using Grpc.Core;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Http.Features;
using Microsoft.Extensions.Logging;
using Vietstar.SharedKernel;

namespace Vietstar.Transport.Grpc;

/// <summary>
/// One gRPC request as the telemetry sees it: the server-generated request ID (the same one the audit rows
/// record), plus what only the interceptor knows, the final status and the size of the response message.
/// </summary>
internal sealed class RpcCallFeature(RequestId requestId, bool measureSizes)
{
    public RequestId RequestId { get; } = requestId;

    /// <summary>Whether anything reads the response size; when nothing does, it is not computed.</summary>
    public bool MeasureSizes { get; } = measureSizes;

    public StatusCode? Status { get; set; }

    public int? ResponseBytes { get; set; }
}

/// <summary>
/// The transport's instruments (System.Diagnostics.Metrics, meter <c>Vietstar.Transport.Grpc</c>). They cost
/// nothing until a listener subscribes (dotnet-counters, or the OTLP exporter of Vietstar.Hosting.HostTelemetry); the method tag
/// is the matched gRPC method, never the raw path, so a caller cannot grow the tag set.
/// </summary>
internal sealed class RpcMetrics
{
    public const string MeterName = "Vietstar.Transport.Grpc";

    private readonly Histogram<double> _duration;
    private readonly Histogram<long> _requestSize;
    private readonly Histogram<long> _responseSize;

    public RpcMetrics(IMeterFactory meters)
    {
        // The factory owns the meter and disposes it with the host.
#pragma warning disable CA2000
        var meter = meters.Create(MeterName);
#pragma warning restore CA2000
        _duration = meter.CreateHistogram<double>("vietstar.rpc.server.duration", "s", "Duration of a gRPC call as the server saw it.",
            advice: new InstrumentAdvice<double> { HistogramBucketBoundaries = [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30] });
        _requestSize = meter.CreateHistogram<long>("vietstar.rpc.server.request.size", "By", "Declared size of the request body.");
        _responseSize = meter.CreateHistogram<long>("vietstar.rpc.server.response.size", "By", "Size of the response message.");
    }

    public bool MeasuresResponseSize => _responseSize.Enabled;

    public void Record(string method, string status, bool aborted, TimeSpan duration, long? requestBytes, int? responseBytes)
    {
        var tags = new TagList { { "rpc.method", method }, { "rpc.grpc.status_code", status }, { "vietstar.rpc.aborted", aborted } };
        _duration.Record(duration.TotalSeconds, tags);
        var methodOnly = new TagList { { "rpc.method", method } };
        if (requestBytes is { } request)
        {
            _requestSize.Record(request, methodOnly);
        }
        if (responseBytes is { } response)
        {
            _responseSize.Record(response, methodOnly);
        }
    }
}

/// <summary>
/// The outermost transport middleware. Every gRPC request gets a server-generated request ID before anything can
/// refuse it: the ID is returned as <c>x-request-id</c> (on refusals and errors too), opens a log scope so every
/// line of the request carries it, and is the <see cref="RequestId"/> of the request's operation context, hence of
/// its audit rows. A client-supplied <c>x-request-id</c> is never read. When the request ends, one log line and
/// the <see cref="RpcMetrics"/> instruments record method, status, duration, sizes and whether the caller left.
/// Nothing here reads, serializes or logs a message, a header value, a cookie or an identity.
/// </summary>
internal sealed partial class RpcTelemetryMiddleware(RequestDelegate next, RpcMetrics metrics, ILogger<RpcTelemetryMiddleware> logger)
{
    public const string RequestIdHeader = "x-request-id";
    private const string UnknownMethod = "unknown";
    private const string NoStatus = "NONE";

    private static readonly Func<ILogger, string, IDisposable?> RequestScope = LoggerMessage.DefineScope<string>("request {RequestId}");

    public async Task InvokeAsync(HttpContext context)
    {
        ArgumentNullException.ThrowIfNull(context);
        if (!GrpcPaths.IsGrpc(context.Request.Path))
        {
            await next(context).ConfigureAwait(false);
            return;
        }
        var call = new RpcCallFeature(RequestId.Generate(), metrics.MeasuresResponseSize || logger.IsEnabled(LogLevel.Information));
        context.Features.Set(call);
        var requestId = call.RequestId.ToString();
        context.Response.Headers[RequestIdHeader] = requestId;
        Activity.Current?.SetTag("vietstar.request_id", requestId);
        var started = Stopwatch.GetTimestamp();
        using (RequestScope(logger, requestId))
        {
            try
            {
                await next(context).ConfigureAwait(false);
            }
            finally
            {
                Record(context, call, requestId, Stopwatch.GetElapsedTime(started));
            }
        }
    }

    private void Record(HttpContext context, RpcCallFeature call, string requestId, TimeSpan duration)
    {
        var method = context.GetEndpoint()?.Metadata.GetMetadata<GrpcMethodMetadata>()?.Method;
        var name = method is null ? UnknownMethod : $"{method.ServiceName}/{method.Name}";
        var status = StatusName(context, call);
        var aborted = context.RequestAborted.IsCancellationRequested;
        var requestBytes = context.Request.ContentLength;
        metrics.Record(name, status, aborted, duration, requestBytes, call.ResponseBytes);

        // Health probes arrive every few seconds: they are measured, and logged only on request.
        var infrastructure = method is not null && method.ServiceName.StartsWith("grpc.", StringComparison.Ordinal);
        var level = infrastructure ? LogLevel.Debug : LogLevel.Information;
        LogCall(logger, level, name, status, duration.TotalMilliseconds, requestBytes ?? -1, call.ResponseBytes ?? -1, aborted, requestId);
    }

    /// <summary>
    /// The status the interceptor recorded (unary calls), else the one in the response headers (trailers-only
    /// replies: refusals of the marker, admission and the framework), else the one in the response trailers
    /// (streaming calls, whose status follows the messages), else none (HTTP 415, or an exception that escaped).
    /// </summary>
    private static string StatusName(HttpContext context, RpcCallFeature call)
    {
        if (call.Status is { } known)
        {
            return known.ToString();
        }
        var written = context.Response.Headers.GrpcStatus.FirstOrDefault()
            ?? context.Features.Get<IHttpResponseTrailersFeature>()?.Trailers.GrpcStatus.FirstOrDefault();
        return int.TryParse(written, NumberStyles.None, CultureInfo.InvariantCulture, out var code) && Enum.IsDefined((StatusCode)code)
            ? ((StatusCode)code).ToString()
            : NoStatus;
    }

    [LoggerMessage(Message = "rpc {Method} {Status} in {DurationMs:F1} ms, request {RequestBytes} B, response {ResponseBytes} B, aborted {Aborted}, id {RequestId}")]
    private static partial void LogCall(
        ILogger logger, LogLevel level, string method, string status, double durationMs, long requestBytes, int responseBytes, bool aborted, string requestId);
}
