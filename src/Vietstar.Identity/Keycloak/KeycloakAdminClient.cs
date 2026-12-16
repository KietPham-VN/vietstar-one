using System.Globalization;
using System.Net;
using System.Net.Http.Headers;
using System.Text.Json;
using System.Text.Json.Serialization;

namespace Vietstar.Identity.Keycloak;

/// <summary>A call to the Keycloak Admin REST API failed. <see cref="Retryable"/> is true for transport and server errors.</summary>
public sealed class KeycloakException(string message, HttpStatusCode? status, bool retryable, Exception? inner = null) : Exception(message, inner)
{
    public HttpStatusCode? Status { get; } = status;
    public bool Retryable { get; } = retryable;
}

/// <summary>The subset of Keycloak's <c>UserRepresentation</c> the provisioner reads and writes.</summary>
public sealed record KeycloakUser
{
    [JsonPropertyName("id")] public string? Id { get; init; }
    [JsonPropertyName("username")] public string? Username { get; init; }
    [JsonPropertyName("email")] public string? Email { get; init; }
    [JsonPropertyName("emailVerified")] public bool? EmailVerified { get; init; }
    [JsonPropertyName("firstName")] public string? FirstName { get; init; }
    [JsonPropertyName("lastName")] public string? LastName { get; init; }
    [JsonPropertyName("enabled")] public bool? Enabled { get; init; }
    [JsonPropertyName("attributes")] public Dictionary<string, List<string>>? Attributes { get; init; }
    [JsonPropertyName("requiredActions")] public List<string>? RequiredActions { get; init; }
    [JsonPropertyName("credentials")] public List<KeycloakCredential>? Credentials { get; init; }
}

/// <summary>Where and as whom the provisioner calls Keycloak. The secret never appears in logs or messages.</summary>
public sealed record KeycloakAdminOptions(Uri Server, string Realm, string ClientId, string ClientSecret, TimeSpan RequestTimeout)
{
    internal Uri Admin(string relative) => new(Server, $"admin/realms/{Uri.EscapeDataString(Realm)}/{relative}");

    internal Uri Token => new(Server, $"realms/{Uri.EscapeDataString(Realm)}/protocol/openid-connect/token");
}

/// <summary>
/// Keycloak Admin REST client authenticated as the <c>vietstar-provisioner</c> service account (client credentials).
/// The service account holds only <c>manage-users</c>, <c>view-users</c> and <c>query-users</c> of the realm.
/// </summary>
public sealed class KeycloakAdminClient(HttpClient http, KeycloakAdminOptions options, TimeProvider? time = null) : IDisposable
{
    public const string UserIdAttribute = "vietstar_user_id";

    private static readonly JsonSerializerOptions Json = new() { DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull };
    private readonly TimeProvider _time = time ?? TimeProvider.System;
    private readonly SemaphoreSlim _tokenLock = new(1, 1);
    // One immutable value, so a reader outside the lock never pairs a token with another token's expiry.
    private volatile CachedToken? _token;

    public KeycloakAdminOptions Options => options;

    /// <summary>The user carrying <c>vietstar_user_id</c> = <paramref name="userId"/>, or null.</summary>
    public async Task<KeycloakUser?> FindByUserIdAsync(Guid userId, CancellationToken cancellationToken)
    {
        var query = Uri.EscapeDataString($"{UserIdAttribute}:{userId}");
        var users = await SendAsync<List<KeycloakUser>>(HttpMethod.Get, $"users?q={query}&exact=true&briefRepresentation=false&max=2", null, cancellationToken)
            .ConfigureAwait(false) ?? [];
        var matches = users.Where(u => u.Attributes?.GetValueOrDefault(UserIdAttribute)?.Contains(userId.ToString()) == true).ToList();
        return matches.Count switch
        {
            0 => null,
            1 => matches[0],
            _ => throw new KeycloakException("several Keycloak users carry the same vietstar_user_id", null, retryable: false),
        };
    }

    public async Task<KeycloakUser?> GetAsync(string id, CancellationToken cancellationToken)
    {
        try
        {
            return await SendAsync<KeycloakUser>(HttpMethod.Get, $"users/{Uri.EscapeDataString(id)}", null, cancellationToken).ConfigureAwait(false);
        }
        catch (KeycloakException error) when (error.Status == HttpStatusCode.NotFound)
        {
            return null;
        }
    }

    /// <summary>Creates the user and returns its Keycloak id. A username or email taken by another user raises CONFLICT (not retryable).</summary>
    public async Task<string> CreateAsync(KeycloakUser user, CancellationToken cancellationToken)
    {
        using var response = await RawAsync(HttpMethod.Post, "users", user, cancellationToken).ConfigureAwait(false);
        var location = response.Headers.Location?.ToString();
        var slash = location?.LastIndexOf('/', StringComparison.Ordinal) ?? -1;
        return slash >= 0 ? location![(slash + 1)..] : throw new KeycloakException("Keycloak did not return the new user's location", response.StatusCode, retryable: true);
    }

    public async Task UpdateAsync(string id, KeycloakUser user, CancellationToken cancellationToken) =>
        (await RawAsync(HttpMethod.Put, $"users/{Uri.EscapeDataString(id)}", user, cancellationToken).ConfigureAwait(false)).Dispose();

    /// <summary>Emails the user a link to perform <paramref name="actions"/> (set password, verify email).</summary>
    public async Task ExecuteActionsEmailAsync(string id, IReadOnlyList<string> actions, TimeSpan lifespan, CancellationToken cancellationToken) =>
        (await RawAsync(
            HttpMethod.Put,
            $"users/{Uri.EscapeDataString(id)}/execute-actions-email?lifespan={((long)lifespan.TotalSeconds).ToString(CultureInfo.InvariantCulture)}",
            actions, cancellationToken).ConfigureAwait(false)).Dispose();

    /// <summary>Ends every Keycloak session of the user.</summary>
    public async Task LogoutAsync(string id, CancellationToken cancellationToken) =>
        (await RawAsync(HttpMethod.Post, $"users/{Uri.EscapeDataString(id)}/logout", null, cancellationToken).ConfigureAwait(false)).Dispose();

    /// <summary>Ends one Keycloak session; an already ended session is fine.</summary>
    public async Task DeleteSessionAsync(string sessionId, CancellationToken cancellationToken)
    {
        try
        {
            (await RawAsync(HttpMethod.Delete, $"sessions/{Uri.EscapeDataString(sessionId)}", null, cancellationToken).ConfigureAwait(false)).Dispose();
        }
        catch (KeycloakException error) when (error.Status == HttpStatusCode.NotFound)
        {
        }
    }

    /// <summary>Sets a temporary password the user must change at the next login. The value is sent only in the request body.</summary>
    public async Task SetTemporaryPasswordAsync(string id, string password, CancellationToken cancellationToken) =>
        (await RawAsync(
            HttpMethod.Put, $"users/{Uri.EscapeDataString(id)}/reset-password",
            new Dictionary<string, object> { ["type"] = "password", ["value"] = password, ["temporary"] = true }, cancellationToken).ConfigureAwait(false)).Dispose();

    /// <summary>Users of the realm in pages (for bounded reconciliation).</summary>
    public async Task<IReadOnlyList<KeycloakUser>> ListAsync(int first, int max, CancellationToken cancellationToken) =>
        await SendAsync<List<KeycloakUser>>(
            HttpMethod.Get, $"users?first={first.ToString(CultureInfo.InvariantCulture)}&max={max.ToString(CultureInfo.InvariantCulture)}&briefRepresentation=false",
            null, cancellationToken).ConfigureAwait(false) ?? [];

    /// <summary>A raw admin call relative to <c>/admin/realms/{realm}/</c>; used to prove the service account's limits.</summary>
    public async Task<HttpStatusCode> ProbeAsync(HttpMethod method, string relative, CancellationToken cancellationToken)
    {
        using var request = new HttpRequestMessage(method, options.Admin(relative));
        request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", await TokenAsync(cancellationToken).ConfigureAwait(false));
        using var response = await http.SendAsync(request, cancellationToken).ConfigureAwait(false);
        return response.StatusCode;
    }

    private async Task<T?> SendAsync<T>(HttpMethod method, string relative, object? body, CancellationToken cancellationToken)
    {
        using var response = await RawAsync(method, relative, body, cancellationToken).ConfigureAwait(false);
        try
        {
            return await response.Content.ReadFromJsonAsync<T>(Json, cancellationToken).ConfigureAwait(false);
        }
        catch (JsonException error)
        {
            throw new KeycloakException("Keycloak returned malformed JSON", response.StatusCode, retryable: true, error);
        }
    }

    private async Task<HttpResponseMessage> RawAsync(HttpMethod method, string relative, object? body, CancellationToken cancellationToken)
    {
        for (var attempt = 0; ; attempt++)
        {
            using var request = new HttpRequestMessage(method, options.Admin(relative));
            request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", await TokenAsync(cancellationToken).ConfigureAwait(false));
            if (body is not null)
            {
                request.Content = JsonContent.Create(body, body.GetType(), options: Json);
            }
            HttpResponseMessage response;
            try
            {
                response = await http.SendAsync(request, cancellationToken).ConfigureAwait(false);
            }
            catch (Exception error) when (error is HttpRequestException or TaskCanceledException && !cancellationToken.IsCancellationRequested)
            {
                throw new KeycloakException("Keycloak is unreachable", null, retryable: true, error);
            }
            if (response.StatusCode == HttpStatusCode.Unauthorized && attempt == 0)
            {
                // The cached service-account token expired early or was revoked: fetch a new one once.
                response.Dispose();
                _token = null;
                continue;
            }
            if (response.IsSuccessStatusCode)
            {
                return response;
            }
            var status = response.StatusCode;
            response.Dispose();
            throw new KeycloakException(
                $"Keycloak answered {(int)status} to {method} {relative.Split('?')[0]}", status,
                retryable: (int)status >= 500 || status is HttpStatusCode.TooManyRequests or HttpStatusCode.RequestTimeout);
        }
    }

    private async Task<string> TokenAsync(CancellationToken cancellationToken)
    {
        if (_token is { } cached && _time.GetUtcNow() < cached.ExpiresAt)
        {
            return cached.Value;
        }
        await _tokenLock.WaitAsync(cancellationToken).ConfigureAwait(false);
        try
        {
            if (_token is { } fresh && _time.GetUtcNow() < fresh.ExpiresAt)
            {
                return fresh.Value;
            }
            using var content = new FormUrlEncodedContent(new Dictionary<string, string>
            {
                ["grant_type"] = "client_credentials",
                ["client_id"] = options.ClientId,
                ["client_secret"] = options.ClientSecret,
            });
            HttpResponseMessage response;
            try
            {
                response = await http.PostAsync(options.Token, content, cancellationToken).ConfigureAwait(false);
            }
            catch (Exception error) when (error is HttpRequestException or TaskCanceledException && !cancellationToken.IsCancellationRequested)
            {
                throw new KeycloakException("Keycloak is unreachable", null, retryable: true, error);
            }
            using (response)
            {
                if (!response.IsSuccessStatusCode)
                {
                    throw new KeycloakException(
                        $"the provisioner service account was refused ({(int)response.StatusCode})", response.StatusCode, retryable: (int)response.StatusCode >= 500);
                }
                var token = await response.Content.ReadFromJsonAsync<TokenResponse>(cancellationToken).ConfigureAwait(false)
                    ?? throw new KeycloakException("empty token response", response.StatusCode, retryable: true);
                _token = new CachedToken(token.AccessToken, _time.GetUtcNow().AddSeconds(Math.Max(5, token.ExpiresIn - 15)));
                return token.AccessToken;
            }
        }
        finally
        {
            _tokenLock.Release();
        }
    }

    public void Dispose() => _tokenLock.Dispose();

    private sealed record CachedToken(string Value, DateTimeOffset ExpiresAt);

    private sealed record TokenResponse([property: JsonPropertyName("access_token")] string AccessToken, [property: JsonPropertyName("expires_in")] int ExpiresIn);
}
