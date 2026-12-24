using System.Collections.Concurrent;
using System.Net;
using System.Text;
using Microsoft.Extensions.Logging;
using Vietstar.Server;

namespace Vietstar.Hosts.Tests;

/// <summary>The anonymous endpoint for the browser's unhandled errors: who may call it, its limits and what it logs.</summary>
[Collection("environment")]
public sealed class ClientErrorsTests
{
    private const string Origin = "http://localhost:4200";
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private sealed class Lines : ILoggerProvider, ILogger
    {
        public ConcurrentQueue<string> Written { get; } = new();

        public ILogger CreateLogger(string categoryName) => this;

        public IDisposable? BeginScope<TState>(TState state)
            where TState : notnull => null;

        public bool IsEnabled(LogLevel logLevel) => logLevel >= LogLevel.Error;

        public void Log<TState>(LogLevel logLevel, Microsoft.Extensions.Logging.EventId eventId, TState state, Exception? exception, Func<TState, Exception?, string> formatter)
        {
            // The logger that fans out to every provider asks only whether one of them is enabled.
            if (IsEnabled(logLevel))
            {
                Written.Enqueue(formatter(state, exception));
            }
        }

        public void Dispose()
        {
            // Nothing to release.
        }
    }

    private static async Task<HttpStatusCode> PostAsync(HttpClient http, int port, string body, string? origin = Origin)
    {
        using var request = new HttpRequestMessage(HttpMethod.Post, new Uri($"http://127.0.0.1:{port}{ClientErrors.Path}"))
        {
            Content = new StringContent(body, Encoding.UTF8, "application/json"),
        };
        if (origin is not null)
        {
            request.Headers.Add("Origin", origin);
        }
        using var response = await http.SendAsync(request, Ct);
        return response.StatusCode;
    }

    [Fact]
    public async Task A_report_becomes_one_log_line()
    {
        var lines = new Lines();
        await using var server = await TransportLayerTests.StartServerAsync(reflection: false, builder => builder.Logging.AddProvider(lines));
        using var http = new HttpClient();

        Assert.Equal(HttpStatusCode.NoContent, await PostAsync(http, server.HttpPort,
            """{"name":"TypeError","code":"NG0100","route":"/admin/users/:userId","frames":["main-Q4FBSTRU.js:1:2345","chunk-BT_7bJSX.js:20:1"]}"""));

        var line = Assert.Single(lines.Written);
        Assert.Equal("browser error TypeError code NG0100 at /admin/users/:userId frames main-Q4FBSTRU.js:1:2345 chunk-BT_7bJSX.js:20:1", line);
    }

    [Fact]
    public async Task Foreign_origins_malformed_and_oversized_reports_are_refused_and_not_logged()
    {
        var lines = new Lines();
        await using var server = await TransportLayerTests.StartServerAsync(reflection: false, builder => builder.Logging.AddProvider(lines));
        using var http = new HttpClient();

        Assert.Equal(HttpStatusCode.Forbidden, await PostAsync(http, server.HttpPort, "{}", origin: null));
        Assert.Equal(HttpStatusCode.Forbidden, await PostAsync(http, server.HttpPort, "{}", "https://evil.example"));
        Assert.Equal(HttpStatusCode.BadRequest, await PostAsync(http, server.HttpPort, "not json"));
        Assert.Equal(HttpStatusCode.BadRequest, await PostAsync(http, server.HttpPort, "null"));
        Assert.Equal(HttpStatusCode.BadRequest, await PostAsync(http, server.HttpPort, $$"""{"message":"{{new string('x', ClientErrors.MaxBodyBytes)}}"}"""));
        Assert.Empty(lines.Written);
    }

    [Fact]
    public async Task Reports_over_the_budget_are_dropped()
    {
        await using var server = await TransportLayerTests.StartServerAsync(reflection: false);
        using var http = new HttpClient();
        var statuses = new List<HttpStatusCode>();
        for (var i = 0; i <= ClientErrors.PerMinute; i++)
        {
            statuses.Add(await PostAsync(http, server.HttpPort, "{}"));
        }
        Assert.Contains(HttpStatusCode.TooManyRequests, statuses);
        Assert.Equal(HttpStatusCode.NoContent, statuses[0]);
    }

    /// <summary>What a browser without our reporter, an older build or a forger may send. All of it is synthetic.</summary>
    [Theory]
    [InlineData("Nguyễn Văn An")]
    [InlineData("an.nguyen@example.test")]
    [InlineData("0912 345 678")]
    [InlineData("password=synthetic-secret")]
    [InlineData("Bearer eyJhbGciOiJub25lIn0.eyJzdWIiOiJ4In0.x")]
    [InlineData("__Host-vietstar_session=synthetic")]
    [InlineData("https://site.example.test/login?code=ONE-TIME#access_token=synthetic")]
    [InlineData("'Nguyễn Văn An' is not a valid name for field customerName")]
    [InlineData("TypeError: 0912345678\\n    at save (https://site.example.test/main-Q4FBSTRU.js?phone=0912345678:1:2)")]
    public async Task Free_text_in_any_field_never_reaches_the_log(string text)
    {
        var lines = new Lines();
        await using var server = await TransportLayerTests.StartServerAsync(reflection: false, builder => builder.Logging.AddProvider(lines));
        using var http = new HttpClient();

        Assert.Equal(HttpStatusCode.NoContent, await PostAsync(http, server.HttpPort,
            $$"""{"name":"{{text}}","code":"{{text}}","route":"/products/{{text}}","frames":["{{text}}",null],"message":"{{text}}","stack":"{{text}}","path":"{{text}}"}"""));

        var line = Assert.Single(lines.Written);
        Assert.Matches(@"\Abrowser error Other code - at /products(?:/\*)+ frames -\z", line);
    }

    [Theory]
    [InlineData(null, "/")]
    [InlineData("/", "/")]
    [InlineData("/operations/branches/:code/menu", "/operations/branches/:code/menu")]
    [InlineData("/products/nguyen-van-an", "/products/*")]
    [InlineData("/admin/users/0191f3a2-7c1e-7b2a-9d3e-123456789012", "/admin/users/*")]
    [InlineData("/a/b/c/d/e/f/g/h/i/j", "/*/*/*/*/*/*/*/*")]
    public void Only_the_words_of_known_routes_are_kept(string? route, string expected) => Assert.Equal(expected, ClientErrors.Route(route));
}
