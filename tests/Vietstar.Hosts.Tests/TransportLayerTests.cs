using System.Diagnostics;
using System.Net;
using System.Net.Sockets;
using Grpc.Core;
using Grpc.Net.Client;
using Grpc.Reflection.V1Alpha;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Http.Features;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Logging.Abstractions;
using Npgsql;
using Vietstar.Application;
using Vietstar.Identity.Sessions;
using Vietstar.Server;
using Vietstar.SharedKernel;
using Vietstar.Transport.Grpc;

namespace Vietstar.Hosts.Tests;

/// <summary>
/// Ports of the legacy transport unit tests in 213da57:crates/transport-grpc: marker.rs, admission.rs, detach.rs,
/// web_security/mod.rs and tests/system.rs. Admission keeps process-wide handler and upload slots, so these run
/// in the serial "environment" collection.
/// </summary>
[Collection("environment")]
public sealed class TransportLayerTests
{
    private const string ListUsers = "/vietstar.identity.v1.UserService/ListUsers";
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private sealed class BodySize : IHttpMaxRequestBodySizeFeature
    {
        public bool IsReadOnly => false;
        public long? MaxRequestBodySize { get; set; }
    }

    /// <summary>A session store that accepts every well-formed token.</summary>
    private sealed class AnySession : ISessionAuthenticator
    {
        public Task<AuthenticatedSession?> AuthenticateAsync(SecretToken token, ClientInfo client, CancellationToken cancellationToken) =>
            Task.FromResult<AuthenticatedSession?>(new(PrincipalId.Generate(), SessionId.Generate(), DateTimeOffset.UtcNow.AddMinutes(30), DateTimeOffset.UtcNow.AddHours(12)));

        public Task<AuthenticatedSession?> FindForSignOutAsync(SecretToken token, CancellationToken cancellationToken) =>
            AuthenticateAsync(token, new ClientInfo("", null), cancellationToken);
    }

    private static IServiceProvider Services { get; } = new ServiceCollection()
        .AddSingleton(new WebSecurity(["https://erp.example.vn"], CookieMode.Secure, []))
        .AddSingleton<ISessionAuthenticator, AnySession>()
        .AddScoped<RequestContext>()
        .AddScoped<CallerAuthenticator>()
        .BuildServiceProvider();

    private static DefaultHttpContext Request(string path, string? contentType = "application/grpc", long length = 16, params (string Name, string Value)[] headers)
    {
        var http = new DefaultHttpContext { RequestServices = Services };
        http.Request.Method = "POST";
        http.Request.Path = path;
        http.Request.ContentType = contentType;
        http.Request.ContentLength = length;
        http.Features.Set<IHttpMaxRequestBodySizeFeature>(new BodySize());
        foreach (var (name, value) in headers)
        {
            http.Request.Headers.Append(name, value);
        }
        return http;
    }

    /// <summary>An upload from the trusted browser origin with a session cookie and its CSRF token, over gRPC-Web.</summary>
    private static DefaultHttpContext Upload()
    {
        var token = SecretToken.Generate();
        var http = Request(AdmissionMiddleware.UploadMethod, "application/grpc-web", 16,
            ("origin", "https://erp.example.vn"), ("cookie", $"{WebSecurity.SecureCookie}={token.Value}"), (WebSecurity.CsrfHeader, token.CsrfToken()));
        http.Features.Set(new TransportFeature(TransportKind.Web));
        return http;
    }

    private static string? GrpcStatus(HttpContext http) => http.Response.Headers.GrpcStatus.FirstOrDefault();

    private static AdmissionMiddleware Admission(RequestDelegate next) => new(next, NullLogger<AdmissionMiddleware>.Instance);

    private static async Task<TransportKind?> MarkAsync(HttpContext http)
    {
        TransportKind? seen = null;
        await new TransportMarkerMiddleware(context =>
        {
            seen = context.Features.Get<TransportFeature>()?.Kind;
            return Task.CompletedTask;
        }).InvokeAsync(http);
        return seen;
    }

    [Fact]
    public async Task Only_grpc_content_types_reach_services_and_native_refuses_browser_headers()
    {
        foreach (var contentType in new[] { "application/grpc-web", "application/grpc-web+proto", "application/grpc-web-text" })
        {
            Assert.Equal(TransportKind.Web, await MarkAsync(Request(ListUsers, contentType, 16, ("origin", "https://erp.example.vn"), ("sec-fetch-site", "same-origin"))));
        }
        foreach (var contentType in new[] { "application/grpc", "application/grpc+proto", "application/grpc;charset=utf-8" })
        {
            Assert.Equal(TransportKind.Native, await MarkAsync(Request(ListUsers, contentType)));
        }
        // A user-initiated fetch is not cross-context.
        Assert.Equal(TransportKind.Native, await MarkAsync(Request(ListUsers, "application/grpc", 16, ("sec-fetch-site", "none"))));
        foreach (var contentType in new[] { null, "text/plain", "application/json", "application/grpcx", "application/x-www-form-urlencoded", "multipart/form-data" })
        {
            var http = Request(ListUsers, contentType);
            Assert.Null(await MarkAsync(http));
            Assert.Equal(StatusCodes.Status415UnsupportedMediaType, http.Response.StatusCode);
        }
        foreach (var browser in new[] { ("origin", "https://erp.example.vn"), ("origin", "null"), ("sec-fetch-site", "cross-site"), ("sec-fetch-site", "same-origin") })
        {
            var http = Request(ListUsers, "application/grpc", 16, browser);
            Assert.Null(await MarkAsync(http));
            Assert.Equal("7", GrpcStatus(http));
        }
        // Paths outside the gRPC packages are not the marker's business.
        var api = Request("/api/healthz", "text/plain");
        var passed = false;
        await new TransportMarkerMiddleware(_ => { passed = true; return Task.CompletedTask; }).InvokeAsync(api);
        Assert.True(passed);
    }

    [Fact]
    public async Task Refusals_are_415_or_a_permission_denied_grpc_status()
    {
        var notGrpc = Request(ListUsers, "application/json");
        await MarkAsync(notGrpc);
        Assert.Equal(StatusCodes.Status415UnsupportedMediaType, notGrpc.Response.StatusCode);
        Assert.False(notGrpc.Response.Headers.ContainsKey("grpc-status"));
        var browser = Request(ListUsers, "application/grpc", 16, ("origin", "https://erp.example.vn"));
        await MarkAsync(browser);
        Assert.Equal(StatusCodes.Status200OK, browser.Response.StatusCode);
        Assert.Equal("7", GrpcStatus(browser));
    }

    [Fact]
    public async Task Base64_bodies_get_room_for_the_encoding()
    {
        const long Body = 300 * 1024;
        var read = false;
        var text = Request(ListUsers, "application/grpc-web-text", Body);
        await Admission(_ => { read = true; return Task.CompletedTask; }).InvokeAsync(text);
        Assert.True(read);
        Assert.Equal(((256 * 1024) + 5 + 2) / 3 * 4, text.Features.Get<IHttpMaxRequestBodySizeFeature>()!.MaxRequestBodySize);
        // The same body in binary framing is more than any ordinary message.
        read = false;
        var binary = Request(ListUsers, "application/grpc-web", Body);
        await Admission(_ => { read = true; return Task.CompletedTask; }).InvokeAsync(binary);
        Assert.False(read);
        Assert.Equal("8", GrpcStatus(binary));
    }

    [Fact]
    public async Task Concurrent_uploads_are_bounded_and_slots_are_released()
    {
        var gate = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var entered = 0;
        var waiting = Admission(async _ => { Interlocked.Increment(ref entered); await gate.Task; });
        var held = Enumerable.Range(0, AdmissionMiddleware.MaxConcurrentUploads)
            .Select(_ => waiting.InvokeAsync(Upload()))
            .ToArray();
        Assert.Equal(AdmissionMiddleware.MaxConcurrentUploads, Volatile.Read(ref entered));
        var busy = Upload();
        await waiting.InvokeAsync(busy);
        Assert.Equal("8", GrpcStatus(busy));
        Assert.Equal(AdmissionMiddleware.MaxConcurrentUploads, Volatile.Read(ref entered));
        // Other methods are not affected by busy upload slots.
        var listed = false;
        await Admission(_ => { listed = true; return Task.CompletedTask; }).InvokeAsync(Request("/vietstar.catalog.v1.ProductService/ListProducts"));
        Assert.True(listed);
        gate.SetResult();
        await Task.WhenAll(held).WaitAsync(TimeSpan.FromSeconds(10), Ct);
        var admitted = false;
        await Admission(_ => { admitted = true; return Task.CompletedTask; }).InvokeAsync(Upload());
        Assert.True(admitted);
    }

    [Fact]
    public async Task Abandoned_handlers_count_against_the_limit()
    {
        var gate = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        RequestDelegate handler = _ => gate.Task;
        // One middleware, as in the application pipeline: the limit belongs to the instance.
        using var admission = Admission(context => handler(context));
        var abandoned = new List<Task>();
        for (var i = 0; i < AdmissionMiddleware.MaxRunningHandlers; i++)
        {
            // Each caller has already gone away; its handler still holds a slot until it finishes.
            var http = Request(ListUsers);
            http.RequestAborted = new CancellationToken(canceled: true);
            abandoned.Add(admission.InvokeAsync(http));
        }
        var reached = false;
        handler = _ => { reached = true; return Task.CompletedTask; };
        var refused = Request(ListUsers);
        await admission.InvokeAsync(refused);
        Assert.False(reached);
        Assert.Equal("8", GrpcStatus(refused));
        // Another application in the same process has its own limit.
        using (var other = Admission(_ => { reached = true; return Task.CompletedTask; }))
        {
            await other.InvokeAsync(Request(ListUsers));
        }
        Assert.True(reached);
        reached = false;
        gate.SetResult();
        await Task.WhenAll(abandoned).WaitAsync(TimeSpan.FromSeconds(10), Ct);
        await admission.InvokeAsync(Request(ListUsers));
        Assert.True(reached);
    }

    [Fact]
    public async Task Handler_results_reach_the_caller()
    {
        var http = Request(ListUsers);
        await Admission(context =>
        {
            context.Response.Headers.GrpcStatus = "0";
            context.Response.Headers["x-answer"] = "42";
            return Task.CompletedTask;
        }).InvokeAsync(http);
        Assert.Equal(("0", "42"), (GrpcStatus(http), http.Response.Headers["x-answer"].ToString()));
    }

    /// <summary>Audit defect D4: only the configured proxy may name the client, and only the hop it appended last.</summary>
    [Fact]
    public void Forwarded_addresses_are_read_only_from_trusted_proxies()
    {
        // S1313: the addresses are test vectors (the DEMO proxy subnet and a Tailscale client), not configuration.
#pragma warning disable S1313
        var caddy = IPAddress.Parse("172.31.250.10");
        var web = new WebSecurity(["https://demo.example.ts.net"], CookieMode.Secure, TrustedProxies.Parse(["172.31.250.10/32"]));
        IPAddress? Resolve(IPAddress? peer, params string[] headers) => web.ClientAddress(peer, headers);
        var client = IPAddress.Parse("100.101.102.103");

        // Through Caddy: the address Caddy determined.
        Assert.Equal(client, Resolve(caddy, "100.101.102.103"));
        // A client-supplied prefix is ignored: the rightmost untrusted hop wins.
        Assert.Equal(client, Resolve(caddy, "203.0.113.9, 100.101.102.103"));
        Assert.Equal(client, Resolve(caddy, "203.0.113.9", "100.101.102.103"));
        // Trusted hops are skipped; a chain of only trusted hops is the peer.
        Assert.Equal(client, Resolve(caddy, "100.101.102.103, 172.31.250.10"));
        Assert.Equal(caddy, Resolve(caddy, "172.31.250.10"));
        // No header, or a malformed last hop: the proxy itself.
        Assert.Equal(caddy, Resolve(caddy));
        Assert.Equal(caddy, Resolve(caddy, "203.0.113.9, not-an-ip"));
        // Direct to the origin (any other peer): the header is ignored.
        var direct = IPAddress.Parse("172.31.250.1");
        Assert.Equal(direct, Resolve(direct, "100.101.102.103"));
        Assert.Equal(IPAddress.Loopback, Resolve(IPAddress.Loopback, "100.101.102.103"));
        Assert.Null(Resolve(null, "100.101.102.103"));
        // Without trusted proxies nothing is ever forwarded.
        var none = new WebSecurity(["https://demo.example.ts.net"], CookieMode.Secure, []);
        Assert.Equal(caddy, none.ClientAddress(caddy, ["100.101.102.103"]));
#pragma warning restore S1313
    }

    /// <summary>
    /// What a session records as its client (<c>identity_sessions.client_ip</c>) is the resolved address: the one the
    /// edge names, and for any other peer the peer, whatever it sends.
    /// </summary>
    [Fact]
    public void Sessions_record_the_resolved_client_address()
    {
        // S1313: the addresses are test vectors (the DEMO proxy subnet and tailnet clients), not configuration.
#pragma warning disable S1313
        var web = new WebSecurity(["https://demo.example.ts.net"], CookieMode.Secure, TrustedProxies.Parse(["172.31.250.10/32"]));
        IPAddress? Recorded(string peer, string forwarded)
        {
            var http = new DefaultHttpContext();
            http.Connection.RemoteIpAddress = IPAddress.Parse(peer);
            http.Request.Headers["x-forwarded-for"] = forwarded;
            http.Request.Headers.UserAgent = "Mozilla/5.0\u0007";
            var client = web.Client(http);
            Assert.Equal("Mozilla/5.0", client.UserAgent);
            return client.Address;
        }

        // Two clients through the edge are recorded apart, IPv6 as it came.
        Assert.Equal(IPAddress.Parse("100.101.102.103"), Recorded("172.31.250.10", "100.101.102.103"));
        Assert.Equal(IPAddress.Parse("100.101.102.104"), Recorded("172.31.250.10", "100.101.102.104"));
        Assert.Equal(IPAddress.Parse("fd7a:115c:a1e0::1234"), Recorded("172.31.250.10", "fd7a:115c:a1e0::1234"));
        // The edge seen through a dual-stack socket is still the edge.
        Assert.Equal(IPAddress.Parse("100.101.102.103"), Recorded("::ffff:172.31.250.10", "100.101.102.103"));
        // Any other peer, the network gateway included, is recorded itself.
        Assert.Equal(IPAddress.Parse("172.31.250.1"), Recorded("172.31.250.1", "100.101.102.103"));
        Assert.Equal(IPAddress.Parse("172.31.250.30"), Recorded("172.31.250.30", "100.101.102.103, 172.31.250.10"));
#pragma warning restore S1313
    }

    [Fact]
    public void Production_requires_secure_cookies_and_public_https_origins()
    {
        static WebSecurity Web(CookieMode cookie, params string[] origins) => new(origins, cookie, []);
        Web(CookieMode.Secure, "https://erp.example.vn").RequireProduction();
        foreach (var origins in new[]
        {
            new[] { "http://localhost:5173" },
            ["https://localhost"],
            ["https://127.0.0.1:8443"],
            ["https://[::1]:8443"],
            ["https://erp.localhost"],
            ["https://erp.example.vn", "http://127.0.0.1:8080"],
        })
        {
            Assert.Throws<InvalidOperationException>(() => Web(CookieMode.Secure, origins).RequireProduction());
        }
        Assert.Throws<InvalidOperationException>(() => Web(CookieMode.InsecureLoopbackDevelopment, "http://localhost:5173").RequireProduction());
    }

    [Fact]
    public async Task Development_reflection_lists_application_and_health()
    {
        await using (var server = await StartServerAsync(reflection: true))
        {
            using var channel = GrpcChannel.ForAddress($"http://127.0.0.1:{server.GrpcPort}");
            using var call = new ServerReflection.ServerReflectionClient(channel).ServerReflectionInfo(cancellationToken: Ct);
            await call.RequestStream.WriteAsync(new ServerReflectionRequest { ListServices = string.Empty }, Ct);
            await call.RequestStream.CompleteAsync();
            Assert.True(await call.ResponseStream.MoveNext(Ct));
            var services = call.ResponseStream.Current.ListServicesResponse.Service.Select(static s => s.Name).ToArray();
            Assert.Contains("vietstar.system.v1.SystemService", services);
            Assert.Contains("grpc.health.v1.Health", services);
        }
        // Reflection is off unless asked for.
        await using (var server = await StartServerAsync(reflection: false))
        {
            using var channel = GrpcChannel.ForAddress($"http://127.0.0.1:{server.GrpcPort}");
            using var call = new ServerReflection.ServerReflectionClient(channel).ServerReflectionInfo(cancellationToken: Ct);
            var error = await Assert.ThrowsAsync<RpcException>(() => call.ResponseStream.MoveNext(Ct));
            Assert.Equal(StatusCode.Unimplemented, error.StatusCode);
        }
    }

    [Fact]
    public async Task Readiness_needs_a_reachable_database_and_is_never_cached()
    {
        using var http = new HttpClient { Timeout = TimeSpan.FromSeconds(10) };
        await using (var server = await StartServerAsync(reflection: false))
        {
            using var live = await http.GetAsync(new Uri($"http://127.0.0.1:{server.HttpPort}/api/healthz"), Ct);
            Assert.Equal(HttpStatusCode.OK, live.StatusCode);
            using var ready = await http.GetAsync(new Uri($"http://127.0.0.1:{server.HttpPort}/api/readyz"), Ct);
            Assert.Equal(HttpStatusCode.ServiceUnavailable, ready.StatusCode);
            Assert.Equal("database not configured", await ready.Content.ReadAsStringAsync(Ct));
            Assert.True(ready.Headers.CacheControl?.NoStore);
        }
        // A database that does not answer: not ready within the two-second budget, and alive all the same.
        await using var unreachable = NpgsqlDataSource.Create("Host=127.0.0.1;Port=9;Username=none;Password=none;Timeout=1");
        await using (var server = await StartServerAsync(reflection: false, builder => builder.Services.AddSingleton(unreachable)))
        {
            var started = Stopwatch.StartNew();
            using var ready = await http.GetAsync(new Uri($"http://127.0.0.1:{server.HttpPort}/api/readyz"), Ct);
            Assert.Equal(HttpStatusCode.ServiceUnavailable, ready.StatusCode);
            Assert.Equal("database unavailable", await ready.Content.ReadAsStringAsync(Ct));
            Assert.True(ready.Headers.CacheControl?.NoStore);
            Assert.True(started.Elapsed < TimeSpan.FromSeconds(5), started.Elapsed.ToString());
            using var live = await http.GetAsync(new Uri($"http://127.0.0.1:{server.HttpPort}/api/healthz"), Ct);
            Assert.Equal(HttpStatusCode.OK, live.StatusCode);
        }
    }

    internal sealed class RunningServer(WebApplication app, int grpcPort, int httpPort) : IAsyncDisposable
    {
        public int GrpcPort { get; } = grpcPort;

        public int HttpPort { get; } = httpPort;

        public async ValueTask DisposeAsync()
        {
            await app.StopAsync();
            await app.DisposeAsync();
        }
    }

    /// <summary>The server without a database: the system, health and (optionally) reflection services only.</summary>
    internal static async Task<RunningServer> StartServerAsync(
        bool reflection, Action<WebApplicationBuilder>? configure = null, string? browserSample = null)
    {
        var (grpc, http) = (FreePort(), FreePort());
        WebApplication? app = null;
        ServerCompositionTests.WithEnvironment(new()
        {
            ["VIETSTAR_GRPC_ADDR"] = $"127.0.0.1:{grpc}",
            ["VIETSTAR_HTTP_ADDR"] = $"127.0.0.1:{http}",
            ["VIETSTAR_TRUSTED_ORIGINS"] = null,
            ["VIETSTAR_TRUSTED_PROXIES"] = null,
            ["VIETSTAR_GRPC_REFLECTION"] = reflection ? "1" : null,
            ["VIETSTAR_BROWSER_TELEMETRY_SAMPLE"] = browserSample,
        }, () => app = ServerApplication.Build([], builder =>
        {
            builder.Logging.SetMinimumLevel(LogLevel.Warning);
            configure?.Invoke(builder);
        }));
        await app!.StartAsync(Ct);
        return new RunningServer(app, grpc, http);
    }

    internal static int FreePort()
    {
        using var listener = new TcpListener(IPAddress.Loopback, 0);
        listener.Start();
        return ((IPEndPoint)listener.LocalEndpoint).Port;
    }
}
