using System.Diagnostics;
using Microsoft.Extensions.DependencyInjection;
using OpenTelemetry;
using OpenTelemetry.Exporter;
using OpenTelemetry.Metrics;
using OpenTelemetry.Resources;
using OpenTelemetry.Trace;

namespace Vietstar.Hosting;

/// <summary>
/// Metrics and traces over OTLP (docs/infrastructure/monitoring.md), off until <c>OTEL_EXPORTER_OTLP_ENDPOINT</c>
/// names a collector; the exporter reads the standard <c>OTEL_*</c> variables. ASP.NET Core, HttpClient, the runtime
/// and Npgsql publish the instruments and activities themselves. An unreachable collector never affects a request:
/// the exporters drop what they cannot send. Logs stay on standard output, where the collector reads them.
/// </summary>
public static class HostTelemetry
{
    private static readonly string[] Meters =
        ["Microsoft.AspNetCore.Hosting", "Microsoft.AspNetCore.Server.Kestrel", "System.Net.Http", "System.Runtime", "Npgsql", "Vietstar.*"];

    private static readonly string[] Sources = ["Microsoft.AspNetCore", "System.Net.Http", "Npgsql", "Vietstar.*"];

    /// <summary>Registers the exporters when a collector is configured; tells whether it did.</summary>
    public static bool AddVietstarTelemetry(this IServiceCollection services, string serviceName)
    {
        ArgumentNullException.ThrowIfNull(services);
        if (string.IsNullOrWhiteSpace(Environment.GetEnvironmentVariable("OTEL_EXPORTER_OTLP_ENDPOINT")))
        {
            return false;
        }
        // One exporter per signal: UseOtlpExporter would send the logs as well, past the collector's redaction.
        services.AddOpenTelemetry()
            .ConfigureResource(resource => resource.AddService(serviceName, autoGenerateServiceInstanceId: false).AddEnvironmentVariableDetector())
            .WithMetrics(metrics => metrics.AddMeter(Meters).AddOtlpExporter(static o => o.Protocol = OtlpExportProtocol.HttpProtobuf))
            .WithTracing(tracing => tracing
                .AddSource(Sources)
                .SetSampler(CreateSampler())
                // Before the exporter: processors run in the order they are added.
                .AddProcessor(new PersonalDataProcessor())
                .AddOtlpExporter(static o => o.Protocol = OtlpExportProtocol.HttpProtobuf));
        return true;
    }

    /// <summary>A caller's own traceparent never decides whether its request is traced: only a local parent does.</summary>
    internal static Sampler CreateSampler()
    {
        var root = new RootSampler();
        return new ParentBasedSampler(root, remoteParentSampled: root, remoteParentNotSampled: root);
    }

    /// <summary>
    /// Every request and delivery, without the noise: health probes, and client spans nothing started (the worker's
    /// polling statements, start-up queries).
    /// </summary>
    private sealed class RootSampler : Sampler
    {
        public override SamplingResult ShouldSample(in SamplingParameters samplingParameters) =>
            new(samplingParameters.Kind == ActivityKind.Client || IsProbe(samplingParameters.Tags)
                ? SamplingDecision.Drop
                : SamplingDecision.RecordAndSample);

        private static bool IsProbe(IEnumerable<KeyValuePair<string, object?>>? tags) =>
            tags?.FirstOrDefault(static tag => tag.Key == "url.path").Value is string path
            && (path is "/api/healthz" or "/api/readyz" || path.StartsWith("/grpc.health.", StringComparison.Ordinal));
    }

    /// <summary>
    /// Removes what identifies a person or is a credential before a span leaves the process: query strings carry
    /// the one-time OIDC code, the framework records the client's address and browser, and a failed span's
    /// description repeats the exception's message.
    /// </summary>
    internal sealed class PersonalDataProcessor : BaseProcessor<Activity>
    {
        private static readonly string[] Removed =
            ["url.query", "url.full", "client.address", "client.port", "network.peer.address", "network.peer.port", "user_agent.original"];

        public override void OnEnd(Activity data)
        {
            ArgumentNullException.ThrowIfNull(data);
            foreach (var tag in Removed)
            {
                data.SetTag(tag, null);
            }
            data.SetStatus(data.Status);
        }
    }
}
