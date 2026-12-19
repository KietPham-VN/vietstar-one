using System.Net;
using System.Net.Http.Headers;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;

namespace Vietstar.Identity.Tests.Harness;

/// <summary>
/// A disposable realm on the test Keycloak, created from the realm-as-code file (infra/keycloak/realm/vietstar.json)
/// with its placeholders filled by synthetic values, on the test Keycloak (<see cref="KeycloakServer"/>).
/// </summary>
public sealed partial class KeycloakRealm : IAsyncDisposable
{
    private static readonly HttpClient Http = new(new SocketsHttpHandler { AllowAutoRedirect = false, UseCookies = false }) { Timeout = TimeSpan.FromSeconds(30) };
    private string? _adminToken;
    private DateTime _adminTokenAt;

    private KeycloakRealm(string name, int appPort, SmtpSink smtp)
    {
        Name = name;
        AppPort = appPort;
        Smtp = smtp;
        WebClientSecret = Convert.ToHexString(RandomNumberGenerator.GetBytes(24));
        ProvisionerSecret = Convert.ToHexString(RandomNumberGenerator.GetBytes(24));
    }

    /// <summary>The test Keycloak (see <see cref="KeycloakServer"/>); started by <see cref="CreateAsync"/>.</summary>
    public static Uri Server => KeycloakServer.Current.Url;

    public string Name { get; }
    public int AppPort { get; }
    public SmtpSink Smtp { get; }
    public string WebClientSecret { get; }
    public string ProvisionerSecret { get; }
    public string Issuer => new Uri(Server, $"realms/{Name}").AbsoluteUri;

    public static async Task<KeycloakRealm> CreateAsync(CancellationToken cancellationToken)
    {
        await KeycloakServer.InstanceAsync().WaitAsync(cancellationToken);
        var realm = new KeycloakRealm("t" + Guid.NewGuid().ToString("N")[..12], IdentityHost.FreePort(), new SmtpSink());
        var values = new Dictionary<string, string>
        {
            ["VIETSTAR_KEYCLOAK_REALM"] = realm.Name,
            ["VIETSTAR_KEYCLOAK_SSL_REQUIRED"] = "none",
            ["VIETSTAR_SMTP_HOST"] = KeycloakServer.Current.HostAlias,
            ["VIETSTAR_SMTP_PORT"] = realm.Smtp.Port.ToString(global::System.Globalization.CultureInfo.InvariantCulture),
            ["VIETSTAR_SMTP_FROM"] = "no-reply@vietstar.test",
            ["VIETSTAR_SMTP_STARTTLS"] = "false",
            ["VIETSTAR_SMTP_AUTH"] = "false",
            ["VIETSTAR_OIDC_CLIENT_SECRET"] = realm.WebClientSecret,
            ["VIETSTAR_KEYCLOAK_PROVISIONER_SECRET"] = realm.ProvisionerSecret,
            // S5332: the test server listens on loopback without TLS.
#pragma warning disable S5332
            ["VIETSTAR_PUBLIC_URL"] = $"http://127.0.0.1:{realm.AppPort}",
#pragma warning restore S5332
            ["VIETSTAR_BACKCHANNEL_LOGOUT_URL"] = $"http://{KeycloakServer.Current.HostAlias}:{realm.AppPort}/api/auth/backchannel-logout",
        };
        var json = Fill(await File.ReadAllTextAsync(Path.Combine(AppContext.BaseDirectory, "realm", "vietstar.json"), cancellationToken), values);
        using var response = await realm.AdminAsync(HttpMethod.Post, "admin/realms", JsonNode.Parse(json), cancellationToken);
        Assert.Equal(HttpStatusCode.Created, response.StatusCode);
        return realm;
    }

    /// <summary>Keycloak's own placeholder syntax: <c>${NAME}</c> or <c>${NAME:default}</c>, upper-case names only.</summary>
    public static string Fill(string json, IReadOnlyDictionary<string, string> values) =>
        Placeholder().Replace(json, match =>
        {
            if (values.TryGetValue(match.Groups[1].Value, out var value))
            {
                return JsonEncodedText.Encode(value).ToString();
            }
            return match.Groups[2].Success ? match.Groups[2].Value : throw new InvalidOperationException($"no value for {match.Groups[1].Value}");
        });

    [GeneratedRegex(@"\$\{([A-Z][A-Z0-9_]*)(?::([^}]*))?\}")]
    private static partial Regex Placeholder();

    public async Task<HttpResponseMessage> AdminAsync(HttpMethod method, string path, JsonNode? body, CancellationToken cancellationToken)
    {
        using var request = new HttpRequestMessage(method, new Uri(Server, path));
        request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", await AdminTokenAsync(cancellationToken));
        if (body is not null)
        {
            request.Content = new StringContent(body.ToJsonString(), Encoding.UTF8, "application/json");
        }
        return await Http.SendAsync(request, cancellationToken);
    }

    public async Task<JsonNode?> AdminJsonAsync(string path, CancellationToken cancellationToken)
    {
        using var response = await AdminAsync(HttpMethod.Get, $"admin/realms/{Name}/{path}", null, cancellationToken);
        response.EnsureSuccessStatusCode();
        return JsonNode.Parse(await response.Content.ReadAsStringAsync(cancellationToken));
    }

    public async Task AdminSendAsync(HttpMethod method, string path, JsonNode? body, CancellationToken cancellationToken)
    {
        using var response = await AdminAsync(method, $"admin/realms/{Name}/{path}", body, cancellationToken);
        Assert.True(response.IsSuccessStatusCode, $"{method} {path}: {(int)response.StatusCode}");
    }

    /// <summary>Creates a Keycloak account directly (bypassing provisioning), returning its id.</summary>
    public async Task<string> CreateUserAsync(JsonObject representation, CancellationToken cancellationToken)
    {
        using var response = await AdminAsync(HttpMethod.Post, $"admin/realms/{Name}/users", representation, cancellationToken);
        Assert.Equal(HttpStatusCode.Created, response.StatusCode);
        return response.Headers.Location!.Segments[^1];
    }

    /// <summary>Makes a provisioned account usable for password sign-in: a permanent password, no pending actions.</summary>
    public async Task ActivateAsync(string id, string password, CancellationToken cancellationToken)
    {
        await AdminSendAsync(HttpMethod.Put, $"users/{id}/reset-password", new JsonObject { ["type"] = "password", ["value"] = password, ["temporary"] = false }, cancellationToken);
        await AdminSendAsync(HttpMethod.Put, $"users/{id}", new JsonObject { ["requiredActions"] = new JsonArray(), ["emailVerified"] = true }, cancellationToken);
    }

    public async Task<JsonArray> SessionsAsync(string userId, CancellationToken cancellationToken) =>
        (await AdminJsonAsync($"users/{userId}/sessions", cancellationToken))!.AsArray();

    /// <summary>A token for the provisioning service account (client credentials), to probe its permissions.</summary>
    public async Task<string> ProvisionerTokenAsync(CancellationToken cancellationToken)
    {
        using var content = new FormUrlEncodedContent(new Dictionary<string, string>
        {
            ["grant_type"] = "client_credentials",
            ["client_id"] = "vietstar-provisioner",
            ["client_secret"] = ProvisionerSecret,
        });
        using var response = await Http.PostAsync(new Uri(Server, $"realms/{Name}/protocol/openid-connect/token"), content, cancellationToken);
        response.EnsureSuccessStatusCode();
        return (await response.Content.ReadFromJsonAsync<JsonObject>(cancellationToken))!["access_token"]!.GetValue<string>();
    }

    private async Task<string> AdminTokenAsync(CancellationToken cancellationToken)
    {
        if (_adminToken is not null && DateTime.UtcNow - _adminTokenAt < TimeSpan.FromSeconds(30))
        {
            return _adminToken;
        }
        var (username, password) = (KeycloakServer.Current.Username, KeycloakServer.Current.Password);
        using var content = new FormUrlEncodedContent(new Dictionary<string, string>
        {
            ["grant_type"] = "password",
            ["client_id"] = "admin-cli",
            ["username"] = username,
            ["password"] = password,
        });
        using var response = await Http.PostAsync(new Uri(Server, "realms/master/protocol/openid-connect/token"), content, cancellationToken);
        response.EnsureSuccessStatusCode();
        _adminToken = (await response.Content.ReadFromJsonAsync<JsonObject>(cancellationToken))!["access_token"]!.GetValue<string>();
        _adminTokenAt = DateTime.UtcNow;
        return _adminToken;
    }

    public async ValueTask DisposeAsync()
    {
        try
        {
            using var response = await AdminAsync(HttpMethod.Delete, $"admin/realms/{Name}", null, CancellationToken.None);
        }
        catch (HttpRequestException)
        {
            // Keycloak may be stopped by a test; the realm then stays in the disposable test container.
        }
        await Smtp.DisposeAsync();
    }
}
