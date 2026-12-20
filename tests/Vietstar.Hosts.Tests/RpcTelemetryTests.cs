using System.Collections.Concurrent;
using System.Diagnostics.Metrics;
using System.Net;
using System.Net.Http.Headers;
using Grpc.Core;
using Grpc.Net.Client;
using Grpc.Reflection.V1Alpha;
using Microsoft.Extensions.Logging;
using Vietstar.SharedKernel;
using Vietstar.System.V1;

namespace Vietstar.Hosts.Tests;

/// <summary>
/// The transport's telemetry over the real listeners: the server-generated request ID on every reply (refusals
/// included), the one log line per call, and the System.Diagnostics.Metrics instruments. The audit rows' side of
/// the correlation is in Vietstar.Catalog.Tests (TransportTests), which has a database.
/// </summary>
[Collection("environment")]
public sealed class RpcTelemetryTests
{
    private const string RequestIdHeader = "x-request-id";
    private const string Ping = "vietstar.system.v1.SystemService/Ping";
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    /// <summary>Keeps the transport's log lines, with their scopes.</summary>
    private sealed class Capture : ILoggerProvider, ISupportExternalScope
    {
        private IExternalScopeProvider _scopes = new LoggerExternalScopeProvider();

        public ConcurrentQueue<(LogLevel Level, string Message, string Scopes)> Lines { get; } = new();

        public ILogger CreateLogger(string categoryName) => new Logger(this);

        public void SetScopeProvider(IExternalScopeProvider scopeProvider) => _scopes = scopeProvider;

        public void Dispose()
        {
            // Nothing to release.
        }

        private sealed class Logger(Capture owner) : ILogger
        {
            public IDisposable? BeginScope<TState>(TState state)
                where TState : notnull => owner._scopes.Push(state);

            public bool IsEnabled(LogLevel logLevel) => true;

            public void Log<TState>(LogLevel logLevel, Microsoft.Extensions.Logging.EventId eventId, TState state, Exception? exception, Func<TState, Exception?, string> formatter)
            {
                var scopes = new List<string>();
                owner._scopes.ForEachScope(static (scope, list) => list.Add(scope?.ToString() ?? string.Empty), scopes);
                owner.Lines.Enqueue((logLevel, formatter(state, exception), string.Join(' ', scopes)));
            }
        }
    }

    private static async Task<(TransportLayerTests.RunningServer Server, Capture Logs)> StartAsync()
    {
        var logs = new Capture();
        var server = await TransportLayerTests.StartServerAsync(reflection: false, builder =>
        {
            builder.Logging.AddProvider(logs);
            builder.Logging.AddFilter<Capture>("Vietstar.Transport.Grpc", LogLevel.Debug);
        });
        return (server, logs);
    }

    private static string RequestIdOf(Metadata headers)
    {
        var id = Assert.Single(headers.GetAll(RequestIdHeader)).Value;
        Assert.True(Guid.TryParse(id, out var parsed) && UuidV7.IsValid(parsed), id);
        return id;
    }

    /// <summary>The call's line, once the middleware wrote it (it does so after the response ended).</summary>
    private static async Task<string> LineAsync(Capture logs, string requestId)
    {
        for (var attempt = 0; attempt < 200; attempt++)
        {
            var line = logs.Lines.FirstOrDefault(l => l.Message.StartsWith("rpc ", StringComparison.Ordinal) && l.Message.Contains(requestId, StringComparison.Ordinal));
            if (line.Message is not null)
            {
                Assert.Contains(requestId, line.Scopes, StringComparison.Ordinal);
                return line.Message;
            }
            await Task.Delay(10, Ct);
        }
        throw new Xunit.Sdk.XunitException($"no call line for {requestId}");
    }

    [Fact]
    public async Task Every_call_returns_a_server_generated_request_id_and_logs_one_line_with_it()
    {
        var (server, logs) = await StartAsync();
        await using var _ = server;
        using var channel = GrpcChannel.ForAddress($"http://127.0.0.1:{server.GrpcPort}");
        var client = new SystemService.SystemServiceClient(channel);

        // A request ID the caller sends is never adopted.
        var chosen = Guid.NewGuid().ToString();
        using var first = client.PingAsync(new PingRequest(), new Metadata { { RequestIdHeader, chosen } }, cancellationToken: Ct);
        await first;
        var firstId = RequestIdOf(await first.ResponseHeadersAsync);
        using var second = client.PingAsync(new PingRequest(), cancellationToken: Ct);
        await second;
        var secondId = RequestIdOf(await second.ResponseHeadersAsync);
        Assert.NotEqual(chosen, firstId);
        Assert.NotEqual(firstId, secondId);

        var line = await LineAsync(logs, firstId);
        Assert.StartsWith($"rpc {Ping} OK in ", line, StringComparison.Ordinal);
        Assert.Contains("aborted False", line, StringComparison.Ordinal);
        // The response size is the message's size; nothing of the message itself is logged.
        Assert.Contains($"response {new PingResponse { Message = "pong", Version = Transport.Grpc.SystemGrpcService.Version }.CalculateSize()} B", line, StringComparison.Ordinal);
        Assert.DoesNotContain("pong", line, StringComparison.Ordinal);
        Assert.Equal(LogLevel.Information, logs.Lines.First(l => l.Message == line).Level);
    }

    [Fact]
    public async Task Refusals_and_unknown_methods_carry_a_request_id_and_never_the_raw_path()
    {
        var (server, logs) = await StartAsync();
        await using var _ = server;
        using var channel = GrpcChannel.ForAddress($"http://127.0.0.1:{server.GrpcPort}");

        // Refused by the marker before any service ran: native gRPC with a browser header.
        using var refused = new SystemService.SystemServiceClient(channel).PingAsync(new PingRequest(), new Metadata { { "origin", "https://erp.example.vn" } }, cancellationToken: Ct);
        var error = await Assert.ThrowsAsync<RpcException>(async () => await refused);
        Assert.Equal(StatusCode.PermissionDenied, error.StatusCode);
        var refusedId = RequestIdOf(await refused.ResponseHeadersAsync);
        Assert.StartsWith($"rpc {Ping} PermissionDenied in ", await LineAsync(logs, refusedId), StringComparison.Ordinal);

        // A method that does not exist: its path is the caller's text, so it is neither logged nor a metric tag.
        var missing = new Method<PingRequest, PingResponse>(MethodType.Unary, "vietstar.system.v1.SystemService", "Forged\tName",
            Marshallers.Create(static m => Google.Protobuf.MessageExtensions.ToByteArray(m), PingRequest.Parser.ParseFrom),
            Marshallers.Create(static m => Google.Protobuf.MessageExtensions.ToByteArray(m), PingResponse.Parser.ParseFrom));
        using var unknown = channel.CreateCallInvoker().AsyncUnaryCall(missing, null, new CallOptions(cancellationToken: Ct), new PingRequest());
        error = await Assert.ThrowsAsync<RpcException>(async () => await unknown);
        Assert.Equal(StatusCode.Unimplemented, error.StatusCode);
        var unknownLine = await LineAsync(logs, RequestIdOf(await unknown.ResponseHeadersAsync));
        Assert.StartsWith("rpc unknown Unimplemented in ", unknownLine, StringComparison.Ordinal);
        Assert.DoesNotContain("Forged", unknownLine, StringComparison.Ordinal);
    }

    [Fact]
    public async Task A_streaming_call_logs_the_status_of_its_trailers()
    {
        var logs = new Capture();
        await using var server = await TransportLayerTests.StartServerAsync(reflection: true, builder =>
        {
            builder.Logging.AddProvider(logs);
            builder.Logging.AddFilter<Capture>("Vietstar.Transport.Grpc", LogLevel.Debug);
        });
        using var channel = GrpcChannel.ForAddress($"http://127.0.0.1:{server.GrpcPort}");
        using var call = new ServerReflection.ServerReflectionClient(channel).ServerReflectionInfo(cancellationToken: Ct);
        await call.RequestStream.WriteAsync(new ServerReflectionRequest { ListServices = string.Empty }, Ct);
        await call.RequestStream.CompleteAsync();
        while (await call.ResponseStream.MoveNext(Ct))
        {
            // Read to the end, so the call completes with its trailers.
        }
        var line = await LineAsync(logs, RequestIdOf(await call.ResponseHeadersAsync));
        Assert.StartsWith("rpc grpc.reflection.v1alpha.ServerReflection/ServerReflectionInfo OK in ", line, StringComparison.Ordinal);
        // Infrastructure calls are logged on request only.
        Assert.Equal(LogLevel.Debug, logs.Lines.First(l => l.Message == line).Level);
    }

    [Fact]
    public async Task A_call_that_returns_after_its_deadline_is_not_logged_as_a_success()
    {
        var (server, logs) = await StartAsync();
        await using var _ = server;
        using var http = new HttpClient { Timeout = TimeSpan.FromSeconds(10) };

        // A deadline that has passed before the handler runs: one microsecond, sent as a native gRPC request.
        using var request = new HttpRequestMessage(HttpMethod.Post, new Uri($"http://127.0.0.1:{server.GrpcPort}/{Ping}"))
        {
            Version = HttpVersion.Version20,
            VersionPolicy = HttpVersionPolicy.RequestVersionExact,
            Content = new ByteArrayContent(new byte[5]),
        };
        request.Content.Headers.ContentType = new MediaTypeHeaderValue("application/grpc");
        request.Headers.TE.ParseAdd("trailers");
        request.Headers.Add("grpc-timeout", "1u");
        using var response = await http.SendAsync(request, Ct);
        var id = Assert.Single(response.Headers.GetValues(RequestIdHeader));
        Assert.StartsWith($"rpc {Ping} DeadlineExceeded in ", await LineAsync(logs, id), StringComparison.Ordinal);
    }

    [Fact]
    public async Task A_request_that_is_not_grpc_still_gets_a_request_id_and_other_paths_get_none()
    {
        var (server, logs) = await StartAsync();
        await using var _ = server;
        using var http = new HttpClient { Timeout = TimeSpan.FromSeconds(10) };

        using var content = new ByteArrayContent([]);
        content.Headers.ContentType = new MediaTypeHeaderValue("application/json");
        using var unsupported = await http.PostAsync(new Uri($"http://127.0.0.1:{server.HttpPort}/{Ping}"), content, Ct);
        Assert.Equal(HttpStatusCode.UnsupportedMediaType, unsupported.StatusCode);
        var id = Assert.Single(unsupported.Headers.GetValues(RequestIdHeader));
        Assert.StartsWith($"rpc {Ping} NONE in ", await LineAsync(logs, id), StringComparison.Ordinal);

        using var health = await http.GetAsync(new Uri($"http://127.0.0.1:{server.HttpPort}/api/healthz"), Ct);
        Assert.False(health.Headers.Contains(RequestIdHeader));
    }

    [Fact]
    public async Task Calls_are_measured_by_method_and_status_without_new_infrastructure()
    {
        var durations = new ConcurrentQueue<(double Seconds, string? Method, string? Status)>();
        var sizes = new ConcurrentQueue<(string Instrument, long Bytes)>();
        using var listener = new MeterListener
        {
            InstrumentPublished = static (instrument, self) =>
            {
                if (instrument.Meter.Name == "Vietstar.Transport.Grpc")
                {
                    self.EnableMeasurementEvents(instrument);
                }
            },
        };
        listener.SetMeasurementEventCallback<double>((_, value, tags, _) =>
        {
            string? method = null, status = null;
            foreach (var tag in tags)
            {
                method = tag.Key == "rpc.method" ? tag.Value as string : method;
                status = tag.Key == "rpc.grpc.status_code" ? tag.Value as string : status;
            }
            durations.Enqueue((value, method, status));
        });
        listener.SetMeasurementEventCallback<long>((instrument, value, _, _) => sizes.Enqueue((instrument.Name, value)));
        listener.Start();

        var (server, logs) = await StartAsync();
        await using var _ = server;
        using var channel = GrpcChannel.ForAddress($"http://127.0.0.1:{server.GrpcPort}");
        using var call = new SystemService.SystemServiceClient(channel).PingAsync(new PingRequest(), cancellationToken: Ct);
        await call;
        await LineAsync(logs, RequestIdOf(await call.ResponseHeadersAsync));

        var duration = Assert.Single(durations, d => d.Method == Ping);
        Assert.Equal("OK", duration.Status);
        Assert.InRange(duration.Seconds, 0, 10);
        Assert.Contains(sizes, s => s.Instrument == "vietstar.rpc.server.response.size" && s.Bytes > 0);
    }
}
