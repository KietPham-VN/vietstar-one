using System.Globalization;
using System.Net;
using Microsoft.Extensions.Logging;
using Vietstar.Server;
using Vietstar.SharedKernel;

namespace Vietstar.Hosts.Tests;

/// <summary>The anonymous endpoint for what page views measured: its switch, its limits and what it turns into metrics and log lines.</summary>
[Collection("environment")]
public sealed class ClientMetricsTests
{
    private const string Ping = "vietstar.system.v1.SystemService/Ping";

    private static Task<HttpStatusCode> PostAsync(HttpClient http, int port, string body, string? origin = BrowserReports.Origin) =>
        BrowserReports.PostAsync(http, port, ClientMetrics.Path, body, origin);

    /// <summary>What one body becomes on a server that accepts metrics: the answer, the measurements and the log lines.</summary>
    private static async Task<(HttpStatusCode Status, string[] Measured, string[] Lines)> SendAsync(string body)
    {
        var lines = new BrowserReports.Lines(LogLevel.Warning);
        using var measured = new BrowserReports.Measurements();
        await using var server = await TransportLayerTests.StartServerAsync(reflection: false, builder => builder.Logging.AddProvider(lines), browserSample: "1");
        using var http = new HttpClient();
        var status = await PostAsync(http, server.HttpPort, body);
        return (status, [.. measured.Taken.Where(static m => !m.Contains(" 0 path=", StringComparison.Ordinal) && !m.Contains(" 0 kind=", StringComparison.Ordinal))], [.. lines.Written]);
    }

    [Theory]
    [InlineData(null, HttpStatusCode.NotFound, 0)]
    [InlineData("0", HttpStatusCode.NotFound, 0)]
    [InlineData("0.25", HttpStatusCode.NoContent, 1)]
    public async Task The_setting_decides_whether_the_endpoint_exists_and_a_gauge_says_so(string? sample, HttpStatusCode expected, int enabled)
    {
        using var measured = new BrowserReports.Measurements();
        await using var server = await TransportLayerTests.StartServerAsync(reflection: false, browserSample: sample);
        using var http = new HttpClient();
        Assert.Equal(expected, await PostAsync(http, server.HttpPort, "{}"));
        measured.Observe();
        Assert.Contains(string.Create(CultureInfo.InvariantCulture, $"vietstar.client.metrics.enabled {enabled}"), measured.Taken);
    }

    [Theory]
    [InlineData("1.5")]
    [InlineData("-1")]
    [InlineData("NaN")]
    [InlineData("yes")]
    public async Task A_setting_that_is_no_share_stops_the_server(string sample) =>
        await Assert.ThrowsAsync<InvalidOperationException>(() => TransportLayerTests.StartServerAsync(reflection: false, browserSample: sample));

    [Fact]
    public async Task Vitals_become_measurements_in_seconds_by_route_and_device()
    {
        var (status, measured, lines) = await SendAsync(
            """{"device":"mobile","vitals":[{"name":"LCP","value":1830,"route":"/products/:slug"},{"name":"INP","value":96,"route":"/contact"},{"name":"CLS","value":0.021,"route":"/"}]}""");
        Assert.Equal(HttpStatusCode.NoContent, status);
        Assert.Equal(
            [
                "vietstar.client.lcp 1.83 route=/products/:slug device=mobile",
                "vietstar.client.inp 0.096 route=/contact device=mobile",
                "vietstar.client.cls 0.021 route=/ device=mobile",
            ],
            measured);
        Assert.Empty(lines);
    }

    [Fact]
    public async Task A_failed_call_is_counted_and_logged_with_the_servers_request_id()
    {
        var id = UuidV7.New();
        var (_, measured, lines) = await SendAsync(
            $$"""{"release":"{{ClientReportGate.OwnRelease}}","calls":[{"method":"{{Ping}}","status":"Internal","requestId":"{{id}}"},{"method":"{{Ping}}","status":"Unavailable"},{"method":"{{Ping}}","status":"NotFound"}]}""");
        Assert.Equal([$"vietstar.client.rpc.failures 1 rpc.method={Ping} rpc.grpc.status_code=Internal", $"vietstar.client.rpc.failures 1 rpc.method={Ping} rpc.grpc.status_code=Unavailable"], measured);
        Assert.Equal([$"browser call failed {Ping} Internal id {id} release {ClientReportGate.OwnRelease}", $"browser call failed {Ping} Unavailable id - release {ClientReportGate.OwnRelease}"], lines);
    }

    /// <summary>What a forger or a broken page may send. All of it is synthetic.</summary>
    [Theory]
    [InlineData("0912345678")]
    [InlineData("an.nguyen@example.test")]
    [InlineData("Bearer eyJhbGciOiJub25lIn0.eyJzdWIiOiJ4In0.x")]
    [InlineData("https://site.example.test/products?q=0912345678#access_token=synthetic")]
    [InlineData("/products/nguyen-van-an")]
    [InlineData("/products/products/products")]
    // An ID, but not one of this server's (UUID version 4).
    [InlineData("0d3b0f9e-8a55-4a3e-9c1d-2f1f0a6b7c8d")]
    public async Task Free_text_in_any_field_becomes_neither_a_label_nor_a_log_line(string text)
    {
        var (status, measured, lines) = await SendAsync(
            $$"""{"release":"{{text}}","device":"{{text}}","text":"{{text}}","vitals":[{"name":"LCP","value":1,"route":"{{text}}","element":"{{text}}"},{"name":"{{text}}","value":1}],"calls":[{"method":"{{text}}","status":"Internal","requestId":"{{text}}","url":"{{text}}"},{"method":"{{Ping}}","status":"{{text}}"},null]}""");
        Assert.Equal(HttpStatusCode.NoContent, status);
        Assert.Equal(["vietstar.client.lcp 0.001 route=other device=unknown", "vietstar.client.rpc.failures 1 rpc.method=unknown rpc.grpc.status_code=Internal"], measured);
        Assert.Equal(["browser call failed unknown Internal id - release other"], lines);
    }

    [Theory]
    [InlineData("LCP", "-1")]
    [InlineData("LCP", "60001")]
    [InlineData("INP", "1e999")]
    [InlineData("CLS", "10.5")]
    [InlineData("CLS", "null")]
    public async Task A_number_out_of_range_is_dropped(string name, string value)
    {
        var (status, measured, _) = await SendAsync($$"""{"device":"mobile","vitals":[{"name":"{{name}}","value":{{value}},"route":"/"}]}""");
        Assert.Equal(HttpStatusCode.NoContent, status);
        Assert.Empty(measured);
    }

    [Fact]
    public async Task One_report_adds_a_few_measurements_however_many_it_holds()
    {
        var vitals = string.Join(',', Enumerable.Repeat("""{"name":"CLS","value":0,"route":"/"}""", 40));
        var calls = string.Join(',', Enumerable.Repeat("""{"method":"x","status":"Internal"}""", 40));
        var (_, measured, lines) = await SendAsync($$"""{"device":"mobile","vitals":[{{vitals}}],"calls":[{{calls}}]}""");
        Assert.Equal(ClientMetrics.MaxVitals + ClientMetrics.MaxCalls, measured.Length);
        Assert.Equal(ClientMetrics.MaxCalls, lines.Length);
    }

    [Fact]
    public async Task Refused_reports_are_counted_and_leave_the_budget_of_errors_alone()
    {
        using var measured = new BrowserReports.Measurements();
        await using var server = await TransportLayerTests.StartServerAsync(reflection: false, browserSample: "0.5");
        using var http = new HttpClient();
        foreach (var series in (string[])["errors reason=budget", "errors reason=invalid", "metrics reason=budget", "metrics reason=invalid"])
        {
            Assert.Contains($"vietstar.client.reports.refused 0 path={series}", measured.Taken);
        }
        Assert.Equal(HttpStatusCode.Forbidden, await PostAsync(http, server.HttpPort, "{}", origin: null));
        Assert.Equal(HttpStatusCode.Forbidden, await PostAsync(http, server.HttpPort, "{}", "https://evil.example"));
        Assert.Equal(HttpStatusCode.BadRequest, await PostAsync(http, server.HttpPort, "not json"));
        Assert.Equal(HttpStatusCode.BadRequest, await PostAsync(http, server.HttpPort, string.Create(CultureInfo.InvariantCulture, $$"""{"x":"{{new string('x', ClientReportGate.MaxBodyBytes)}}"}""")));

        var statuses = new List<HttpStatusCode>();
        for (var i = 0; i <= ClientMetrics.PerMinute; i++)
        {
            statuses.Add(await PostAsync(http, server.HttpPort, "{}"));
        }
        Assert.Contains(HttpStatusCode.TooManyRequests, statuses);
        Assert.Equal(HttpStatusCode.NoContent, await BrowserReports.PostAsync(http, server.HttpPort, ClientErrors.Path, "{}"));
        Assert.Equal(2, measured.Taken.Count(static m => m == "vietstar.client.reports.refused 1 path=metrics reason=invalid"));
        Assert.Contains("vietstar.client.reports.refused 1 path=metrics reason=budget", measured.Taken);
    }
}
