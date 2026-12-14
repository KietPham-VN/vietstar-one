using Vietstar.Hosting;
using Vietstar.Server;
using Vietstar.Transport.Grpc;

namespace Vietstar.Hosts.Tests;

/// <summary>Ports of the legacy 213da57:apps/server/src/config.rs and identity_config.rs unit tests.</summary>
[Collection("environment")]
public sealed class ServerSettingsTests
{
    private const string Loopback = "127.0.0.1:50051";
    private const string Public = "0.0.0.0:50051";

    private static T With<T>(Dictionary<string, string?> values, Func<T> read)
    {
        var result = default(T);
        ServerCompositionTests.WithEnvironment(values, () => result = read());
        return result!;
    }

    [Fact]
    public void The_environment_defaults_to_development_and_rejects_unknown_values()
    {
        Assert.Equal(HostEnvironment.Development, With(new() { ["VIETSTAR_ENVIRONMENT"] = null }, HostSettings.Environment));
        Assert.Equal(HostEnvironment.Development, With(new() { ["VIETSTAR_ENVIRONMENT"] = "development" }, HostSettings.Environment));
        Assert.Equal(HostEnvironment.Production, With(new() { ["VIETSTAR_ENVIRONMENT"] = "production" }, HostSettings.Environment));
        foreach (var value in new[] { "prod", "Production", "staging", "1" })
        {
            Assert.Throws<InvalidOperationException>(() => With(new() { ["VIETSTAR_ENVIRONMENT"] = value }, HostSettings.Environment));
        }
    }

    [Fact]
    public void Lists_drop_blank_items()
    {
        Assert.Equal(["a", "b"], With(new() { ["VIETSTAR_TEST_LIST"] = " a, ,b ," }, () => HostSettings.List("VIETSTAR_TEST_LIST")));
        Assert.Empty(With(new() { ["VIETSTAR_TEST_LIST"] = "" }, () => HostSettings.List("VIETSTAR_TEST_LIST")));
        Assert.Empty(With(new() { ["VIETSTAR_TEST_LIST"] = null }, () => HostSettings.List("VIETSTAR_TEST_LIST")));
    }

    /// <summary>The server's web-security settings for one environment and gRPC listener.</summary>
    private static WebSecurity Check(string environment, string listener, string? origins, string? cookies, string? proxies) =>
        With(new()
        {
            ["VIETSTAR_ENVIRONMENT"] = environment,
            ["VIETSTAR_GRPC_ADDR"] = listener,
            ["VIETSTAR_HTTP_ADDR"] = "127.0.0.1:8000",
            ["VIETSTAR_TRUSTED_ORIGINS"] = origins,
            ["VIETSTAR_INSECURE_DEV_COOKIES"] = cookies,
            ["VIETSTAR_TRUSTED_PROXIES"] = proxies,
        }, () => ServerSettings.FromEnvironment().WebSecurity);

    [Fact]
    public void Production_requires_explicit_public_https_origins_proxies_and_secure_cookies()
    {
        const string Origin = "https://erp.example.vn";
        foreach (var proxies in new[] { "none", "10.0.0.0/8", "10.0.0.5, 192.168.1.0/24" })
        {
            Assert.Equal(CookieMode.Secure, Check("production", Loopback, Origin, null, proxies).Cookie);
        }
        Assert.Equal(CookieMode.Secure, Check("production", Loopback, Origin, "0", "none").Cookie);
        // A loopback listener does not make the defaults acceptable.
        var refused = new (string? Origins, string? Cookies, string? Proxies)[]
        {
            (null, null, "none"),
            (Origin, null, null),
            (Origin, "1", "none"),
            ("http://localhost:5173", null, "none"),
            ("https://localhost:8443", null, "none"),
            ("https://erp.example.vn,http://127.0.0.1:8080", null, "none"),
            (Origin, null, "everyone"),
        };
        foreach (var (origins, cookies, proxies) in refused)
        {
            foreach (var listener in new[] { Loopback, Public })
            {
                Assert.Throws<InvalidOperationException>(() => Check("production", listener, origins, cookies, proxies));
            }
        }
        var error = Assert.Throws<InvalidOperationException>(() => Check("production", Loopback, Origin, null, null));
        Assert.Contains("VIETSTAR_TRUSTED_PROXIES", error.Message, StringComparison.Ordinal);
    }

    [Fact]
    public void Development_keeps_loopback_conveniences()
    {
        // Default origins on a loopback listener only.
        Assert.Equal(["http://localhost:5173", "http://127.0.0.1:5173"], Check("development", Loopback, null, null, null).TrustedOrigins);
        Assert.Throws<InvalidOperationException>(() => Check("development", Public, null, null, null));
        Assert.Equal(CookieMode.InsecureLoopbackDevelopment, Check("development", Loopback, "http://localhost:5173", "1", null).Cookie);
        Assert.Throws<InvalidOperationException>(() => Check("development", Loopback, "https://erp.example.vn", "1", null));
        // Public origins without declared proxies still start.
        Assert.Equal(CookieMode.Secure, Check("development", Loopback, "https://erp.example.vn", null, null).Cookie);
        Assert.Throws<InvalidOperationException>(() => Check("development", Loopback, null, "yes", null));
        Assert.Throws<InvalidOperationException>(() => Check("development", Loopback, null, null, "not-an-ip"));
    }

    [Fact]
    public void Reflection_rejects_non_loopback_listeners()
    {
        static ServerSettings Reflection(string environment, string listener) => With(new()
        {
            ["VIETSTAR_ENVIRONMENT"] = environment,
            ["VIETSTAR_GRPC_ADDR"] = listener,
            ["VIETSTAR_HTTP_ADDR"] = "127.0.0.1:8000",
            ["VIETSTAR_TRUSTED_ORIGINS"] = "https://erp.example.vn",
            ["VIETSTAR_TRUSTED_PROXIES"] = "none",
            ["VIETSTAR_GRPC_REFLECTION"] = "1",
        }, ServerSettings.FromEnvironment);

        Assert.True(Reflection("development", Loopback).Reflection);
        Assert.True(Reflection("development", "[::1]:50051").Reflection);
        Assert.Contains("loopback", Assert.Throws<InvalidOperationException>(() => Reflection("development", Public)).Message, StringComparison.Ordinal);
        Assert.Throws<InvalidOperationException>(() => Reflection("development", "192.0.2.10:50051"));
        Assert.Throws<InvalidOperationException>(() => Reflection("production", Loopback));
        Assert.False(With(new()
        {
            ["VIETSTAR_GRPC_ADDR"] = Loopback,
            ["VIETSTAR_HTTP_ADDR"] = "127.0.0.1:8000",
            ["VIETSTAR_TRUSTED_ORIGINS"] = null,
            ["VIETSTAR_TRUSTED_PROXIES"] = null,
            ["VIETSTAR_GRPC_REFLECTION"] = null,
        }, ServerSettings.FromEnvironment).Reflection);
    }
}
