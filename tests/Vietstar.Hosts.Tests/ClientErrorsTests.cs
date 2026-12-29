using System.Net;
using Microsoft.Extensions.Logging;
using Vietstar.Server;

namespace Vietstar.Hosts.Tests;

/// <summary>The anonymous endpoint for the browser's unhandled errors: who may call it, its limits and what it logs.</summary>
[Collection("environment")]
public sealed class ClientErrorsTests
{
    private static Task<HttpStatusCode> PostAsync(HttpClient http, int port, string body, string? origin = BrowserReports.Origin) =>
        BrowserReports.PostAsync(http, port, ClientErrors.Path, body, origin);

    [Fact]
    public async Task A_report_becomes_one_log_line()
    {
        var lines = new BrowserReports.Lines(LogLevel.Error);
        await using var server = await TransportLayerTests.StartServerAsync(reflection: false, builder => builder.Logging.AddProvider(lines));
        using var http = new HttpClient();

        Assert.Equal(HttpStatusCode.NoContent, await PostAsync(http, server.HttpPort,
            """{"name":"TypeError","code":"NG0100","route":"/admin/users/:userId","frames":["main-Q4FBSTRU.js:1:2345","chunk-BT_7bJSX.js:20:1"]}"""));

        var line = Assert.Single(lines.Written);
        Assert.Equal("browser error TypeError code NG0100 at /admin/users/:userId frames main-Q4FBSTRU.js:1:2345 chunk-BT_7bJSX.js:20:1 kind error release unknown", line);
    }

    [Fact]
    public async Task Foreign_origins_malformed_and_oversized_reports_are_refused_and_not_logged()
    {
        var lines = new BrowserReports.Lines(LogLevel.Error);
        await using var server = await TransportLayerTests.StartServerAsync(reflection: false, builder => builder.Logging.AddProvider(lines));
        using var http = new HttpClient();

        Assert.Equal(HttpStatusCode.Forbidden, await PostAsync(http, server.HttpPort, "{}", origin: null));
        Assert.Equal(HttpStatusCode.Forbidden, await PostAsync(http, server.HttpPort, "{}", "https://evil.example"));
        Assert.Equal(HttpStatusCode.BadRequest, await PostAsync(http, server.HttpPort, "not json"));
        Assert.Equal(HttpStatusCode.BadRequest, await PostAsync(http, server.HttpPort, "null"));
        Assert.Equal(HttpStatusCode.BadRequest, await PostAsync(http, server.HttpPort, $$"""{"message":"{{new string('x', ClientReportGate.MaxBodyBytes)}}"}"""));
        Assert.Empty(lines.Written);
    }

    [Fact]
    public async Task A_script_that_did_not_load_and_the_release_of_the_page_are_told_apart()
    {
        var lines = new BrowserReports.Lines(LogLevel.Error);
        using var measured = new BrowserReports.Measurements();
        await using var server = await TransportLayerTests.StartServerAsync(reflection: false, builder => builder.Logging.AddProvider(lines));
        using var http = new HttpClient();
        // Every series is there before its first error, or an alert on its increase would miss that one.
        Assert.Equal(6, measured.Taken.Count(static m => m.StartsWith("vietstar.client.errors 0 ", StringComparison.Ordinal)));

        Assert.Equal(HttpStatusCode.NoContent, await PostAsync(http, server.HttpPort,
            $$"""{"name":"TypeError","route":"/contact","frames":[],"kind":"chunk","release":"{{ClientReportGate.OwnRelease}}"}"""));
        Assert.Equal(HttpStatusCode.NoContent, await PostAsync(http, server.HttpPort, """{"name":"TypeError","route":"/contact","frames":[],"release":"sha-0000000"}"""));

        Assert.Equal(
            [
                $"browser error TypeError code - at /contact frames - kind chunk release {ClientReportGate.OwnRelease}",
                "browser error TypeError code - at /contact frames - kind error release other",
            ],
            lines.Written);
        Assert.Contains("vietstar.client.errors 1 kind=chunk release=current", measured.Taken);
        Assert.Contains("vietstar.client.errors 1 kind=error release=other", measured.Taken);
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
        var lines = new BrowserReports.Lines(LogLevel.Error);
        await using var server = await TransportLayerTests.StartServerAsync(reflection: false, builder => builder.Logging.AddProvider(lines));
        using var http = new HttpClient();

        Assert.Equal(HttpStatusCode.NoContent, await PostAsync(http, server.HttpPort,
            $$"""{"name":"{{text}}","code":"{{text}}","route":"/products/{{text}}","frames":["{{text}}",null],"kind":"{{text}}","release":"{{text}}","message":"{{text}}","stack":"{{text}}","path":"{{text}}"}"""));

        var line = Assert.Single(lines.Written);
        Assert.Matches(@"\Abrowser error Other code - at /products(?:/\*)+ frames - kind error release (?:unknown|other)\z", line);
    }

    [Theory]
    [InlineData(null, "/")]
    [InlineData("/", "/")]
    [InlineData("/operations/branches/:code/menu", "/operations/branches/:code/menu")]
    [InlineData("/products/nguyen-van-an", "/products/*")]
    [InlineData("/admin/users/0191f3a2-7c1e-7b2a-9d3e-123456789012", "/admin/users/*")]
    [InlineData("/a/b/c/d/e/f/g/h/i/j", "/*/*/*/*/*/*/*/*")]
    public void Only_the_words_of_known_routes_are_kept(string? route, string expected) => Assert.Equal(expected, ClientRoutes.Mask(route));
}
