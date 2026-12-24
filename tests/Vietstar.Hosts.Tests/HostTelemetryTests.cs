using System.Diagnostics;
using System.Net;
using System.Text;
using Microsoft.Extensions.DependencyInjection;
using OpenTelemetry.Trace;
using Vietstar.Hosting;

namespace Vietstar.Hosts.Tests;

/// <summary>What the OTLP export sends and what never leaves the process (docs/infrastructure/monitoring.md).</summary>
[Collection("environment")]
public sealed class HostTelemetryTests
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private static bool IsSampled(ActivityKind kind, string? path = null, ActivityContext parent = default)
    {
        KeyValuePair<string, object?>[] tags = path is null ? [] : [new("url.path", path)];
        var parameters = new SamplingParameters(parent, ActivityTraceId.CreateRandom(), "span", kind, tags, null);
        return HostTelemetry.CreateSampler().ShouldSample(parameters).Decision == SamplingDecision.RecordAndSample;
    }

    private static ActivityContext Parent(ActivityTraceFlags flags, bool remote) =>
        new(ActivityTraceId.CreateRandom(), ActivitySpanId.CreateRandom(), flags, isRemote: remote);

    [Fact]
    public void Requests_and_deliveries_are_traced_but_probes_and_polling_are_not()
    {
        Assert.True(IsSampled(ActivityKind.Server, "/vietstar.system.v1.SystemService/Ping"));
        Assert.True(IsSampled(ActivityKind.Internal));
        Assert.False(IsSampled(ActivityKind.Server, "/api/healthz"));
        Assert.False(IsSampled(ActivityKind.Server, "/api/readyz"));
        Assert.False(IsSampled(ActivityKind.Server, "/grpc.health.v1.Health/Check"));
        Assert.False(IsSampled(ActivityKind.Client));
    }

    [Fact]
    public void Only_a_local_parent_decides_for_its_children()
    {
        Assert.True(IsSampled(ActivityKind.Client, parent: Parent(ActivityTraceFlags.Recorded, remote: false)));
        Assert.False(IsSampled(ActivityKind.Client, parent: Parent(ActivityTraceFlags.None, remote: false)));
        Assert.True(IsSampled(ActivityKind.Server, "/x", Parent(ActivityTraceFlags.None, remote: true)));
        Assert.False(IsSampled(ActivityKind.Server, "/api/readyz", Parent(ActivityTraceFlags.Recorded, remote: true)));
    }

    [Fact]
    public void Nothing_is_registered_without_a_collector()
    {
        ServerCompositionTests.WithEnvironment(new() { ["OTEL_EXPORTER_OTLP_ENDPOINT"] = null }, static () =>
        {
            var services = new ServiceCollection();
            Assert.False(services.AddVietstarTelemetry("test"));
            Assert.Empty(services);
        });
    }

    [Fact]
    public void A_failed_span_keeps_its_status_and_loses_its_description()
    {
        using var span = new Activity("query").SetStatus(ActivityStatusCode.Error, "invalid input \"an@example.test\"");
        using var processor = new HostTelemetry.PersonalDataProcessor();
        processor.OnEnd(span);
        Assert.Equal(ActivityStatusCode.Error, span.Status);
        Assert.Null(span.StatusDescription);
    }

    /// <summary>
    /// Against a real listener in place of the collector: the exported bytes hold the request's path and none of its
    /// query, browser or address, and no signal but traces and metrics is sent.
    /// </summary>
    [Fact]
    public async Task Exported_spans_carry_no_query_browser_or_address()
    {
        var port = TransportLayerTests.FreePort();
        using var collector = new HttpListener();
        collector.Prefixes.Add($"http://127.0.0.1:{port}/");
        collector.Start();
        var received = new List<(string Path, string Body)>();
        var receiving = Task.Run(async () =>
        {
            try
            {
                while (true)
                {
                    var context = await collector.GetContextAsync();
                    using var body = new MemoryStream();
                    await context.Request.InputStream.CopyToAsync(body, Ct);
                    lock (received)
                    {
                        received.Add((context.Request.Url!.AbsolutePath, Encoding.Latin1.GetString(body.ToArray())));
                    }
                    context.Response.Close();
                }
            }
            catch (Exception error) when (error is HttpListenerException or ObjectDisposedException)
            {
                // The test stopped the collector.
            }
        }, Ct);

        // Built inside the environment scope of StartServerAsync; the endpoint is set around it.
        Environment.SetEnvironmentVariable("OTEL_EXPORTER_OTLP_ENDPOINT", $"http://127.0.0.1:{port}");
        try
        {
            await using var server = await TransportLayerTests.StartServerAsync(reflection: false);
            using var http = new HttpClient();
            http.DefaultRequestHeaders.UserAgent.ParseAdd("Private-Browser/9");
            using var response = await http.GetAsync(new Uri($"http://127.0.0.1:{server.HttpPort}/visited?code=ONE-TIME-CODE"), Ct);
        }
        finally
        {
            Environment.SetEnvironmentVariable("OTEL_EXPORTER_OTLP_ENDPOINT", null);
        }
        // Stopping the server flushed both exporters.
        collector.Stop();
        await receiving;

        Assert.All(received, static r => Assert.True(r.Path is "/v1/traces" or "/v1/metrics", r.Path));
        Assert.Contains(received, static r => r.Path == "/v1/metrics" && r.Body.Contains("http.server.request.duration", StringComparison.Ordinal));
        var traces = string.Concat(received.Where(static r => r.Path == "/v1/traces").Select(static r => r.Body));
        Assert.Contains("/visited", traces, StringComparison.Ordinal);
        Assert.Contains("vietstar-server", traces, StringComparison.Ordinal);
        Assert.DoesNotContain("ONE-TIME-CODE", traces, StringComparison.Ordinal);
        Assert.DoesNotContain("Private-Browser", traces, StringComparison.Ordinal);
        Assert.DoesNotContain("client.address", traces, StringComparison.Ordinal);
        Assert.DoesNotContain("network.peer", traces, StringComparison.Ordinal);
    }
}
