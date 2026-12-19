using System.Globalization;
using Vietstar.Database;

namespace Vietstar.Identity.Sessions;

/// <summary>Application session lifetimes (legacy <c>SessionConfig</c>).</summary>
public sealed record SessionOptions
{
    public TimeSpan IdleTimeout { get; init; } = TimeSpan.FromMinutes(30);
    public TimeSpan AbsoluteTimeout { get; init; } = TimeSpan.FromHours(12);

    /// <summary>The idle deadline and last-seen time are written at most this often per session.</summary>
    public TimeSpan TouchInterval { get; init; } = TimeSpan.FromSeconds(60);

    public SessionOptions Validate()
    {
        var valid = IdleTimeout >= TimeSpan.FromMinutes(1) && IdleTimeout <= AbsoluteTimeout
            && AbsoluteTimeout <= TimeSpan.FromDays(30)
            && TouchInterval >= TimeSpan.FromSeconds(1) && TouchInterval < IdleTimeout;
        return valid ? this : throw new InvalidOperationException(
            "session lifetimes must satisfy 1 minute <= VIETSTAR_SESSION_IDLE_MINUTES <= VIETSTAR_SESSION_ABSOLUTE_HOURS <= 30 days");
    }

    public static SessionOptions FromEnvironment() => new SessionOptions
    {
        IdleTimeout = TimeSpan.FromMinutes(Number("VIETSTAR_SESSION_IDLE_MINUTES", 30)),
        AbsoluteTimeout = TimeSpan.FromHours(Number("VIETSTAR_SESSION_ABSOLUTE_HOURS", 12)),
    }.Validate();

    internal static int Number(string name, int fallback)
    {
        if (Settings.Read(name) is not { } raw)
        {
            return fallback;
        }
        return int.TryParse(raw, NumberStyles.None, CultureInfo.InvariantCulture, out var value) && value > 0
            ? value
            : throw new InvalidOperationException($"{name} must be a positive whole number");
    }
}

/// <summary>
/// The Keycloak relying-party settings of the backend-for-frontend. The client secret is read from
/// <c>VIETSTAR_OIDC_CLIENT_SECRET_FILE</c> in production; redirect URIs are derived exactly from the public URL.
/// </summary>
public sealed record OidcOptions
{
    /// <summary>The issuer, e.g. <c>https://auth.example.vn/realms/vietstar</c>.</summary>
    public required Uri Authority { get; init; }

    /// <summary>Where the discovery document is fetched; defaults to the realm's well-known URL under <see cref="InternalUrl"/> or the authority.</summary>
    public Uri? MetadataUrl { get; init; }

    /// <summary>
    /// Keycloak's base on the internal network (<c>VIETSTAR_KEYCLOAK_INTERNAL_URL</c>, e.g. <c>http://keycloak:8080/auth/</c>)
    /// for discovery, tokens, keys and the admin API. Keycloak must run with <c>hostname-backchannel-dynamic</c> so the
    /// discovery document fetched there names internal back-channel endpoints and the public issuer and browser endpoints.
    /// </summary>
    public Uri? InternalUrl { get; init; }

    /// <summary>The discovery document the handler reads.</summary>
    public Uri EffectiveMetadataUrl => MetadataUrl
        ?? (InternalUrl is { } internalUrl
            ? new Uri(internalUrl, $"realms/{Uri.EscapeDataString(KeycloakRealm.Realm)}/.well-known/openid-configuration")
            : new Uri(Issuer + "/.well-known/openid-configuration"));

    public required string ClientId { get; init; }

    public required string ClientSecret { get; init; }

    /// <summary>The public origin of the application, e.g. <c>https://vietstar.example.vn</c>.</summary>
    public required Uri PublicUrl { get; init; }

    public bool RequireHttpsMetadata { get; init; } = true;

    /// <summary>Minimum time between two refresh attempts of one session (failed attempts block for this long).</summary>
    public TimeSpan RefreshInterval { get; init; } = TimeSpan.FromSeconds(30);

    /// <summary>Bound on one call to the identity provider.</summary>
    public TimeSpan RequestTimeout { get; init; } = TimeSpan.FromSeconds(5);

    /// <summary>The <c>execute-actions-email</c> link lifetime for newly provisioned accounts.</summary>
    public TimeSpan ActionsLinkLifespan { get; init; } = TimeSpan.FromHours(72);

    /// <summary>Keycloak service account used for provisioning (manage-users, view-users, query-users only).</summary>
    public string ProvisionerClientId { get; init; } = "vietstar-provisioner";

    public string? ProvisionerClientSecret { get; init; }

    public string Issuer => Authority.AbsoluteUri.TrimEnd('/');

    public Uri CallbackUri => new(PublicUrl, "/api/auth/callback");

    public Uri PostLogoutRedirectUri => new(PublicUrl, "/login");

    public Uri BackchannelLogoutUri => new(PublicUrl, "/api/auth/backchannel-logout");

    /// <summary>The Keycloak realm name and the server base the host calls (<see cref="InternalUrl"/> when set).</summary>
    public (Uri Server, string Realm) KeycloakRealm => Keycloak.KeycloakUrls.Split(Authority, InternalUrl);

    /// <summary>Provisioning settings when the provisioner secret is configured.</summary>
    public Keycloak.KeycloakProvisioningOptions? Provisioning => ProvisionerClientSecret is { Length: > 0 } secret
        ? new Keycloak.KeycloakProvisioningOptions
        {
            Authority = Authority,
            InternalUrl = InternalUrl,
            ClientId = ProvisionerClientId,
            ClientSecret = secret,
            RequestTimeout = RequestTimeout,
            ActionsLinkLifespan = ActionsLinkLifespan,
        }
        : null;

    public static OidcOptions? FromEnvironment(bool production)
    {
        var authority = Settings.Read("VIETSTAR_OIDC_AUTHORITY");
        if (authority is null)
        {
            return production ? throw new InvalidOperationException("VIETSTAR_OIDC_AUTHORITY is required in production") : null;
        }
        if (production && Environment.GetEnvironmentVariable("VIETSTAR_OIDC_CLIENT_SECRET") is { Length: > 0 })
        {
            throw new InvalidOperationException("in production the OIDC client secret must come from VIETSTAR_OIDC_CLIENT_SECRET_FILE");
        }
        var metadata = Settings.Read("VIETSTAR_OIDC_METADATA_URL");
        var options = new OidcOptions
        {
            Authority = Absolute(authority, "VIETSTAR_OIDC_AUTHORITY"),
            MetadataUrl = metadata is null ? null : Absolute(metadata, "VIETSTAR_OIDC_METADATA_URL"),
            InternalUrl = Keycloak.KeycloakUrls.InternalFromEnvironment(),
            ClientId = Settings.Required("VIETSTAR_OIDC_CLIENT_ID"),
            ClientSecret = Settings.Required("VIETSTAR_OIDC_CLIENT_SECRET"),
            PublicUrl = Absolute(Settings.Required("VIETSTAR_PUBLIC_URL"), "VIETSTAR_PUBLIC_URL"),
            RequireHttpsMetadata = production || Settings.Read("VIETSTAR_OIDC_REQUIRE_HTTPS_METADATA") != "0",
            ProvisionerClientId = Settings.Read("VIETSTAR_KEYCLOAK_PROVISIONER_CLIENT_ID") ?? "vietstar-provisioner",
            ProvisionerClientSecret = Settings.Read("VIETSTAR_KEYCLOAK_PROVISIONER_SECRET"),
        };
        return options.Validate(production);
    }

    /// <summary>Refuses insecure combinations: plain HTTP or disabled metadata checks in production, paths or queries in the public URL.</summary>
    public OidcOptions Validate(bool production)
    {
        if (PublicUrl.AbsolutePath != "/" || !string.IsNullOrEmpty(PublicUrl.Query) || !string.IsNullOrEmpty(PublicUrl.Fragment))
        {
            throw new InvalidOperationException("VIETSTAR_PUBLIC_URL must be an origin without path, query or fragment");
        }
        if (string.IsNullOrWhiteSpace(ClientId) || string.IsNullOrWhiteSpace(ClientSecret))
        {
            throw new InvalidOperationException("the OIDC client id and secret are required");
        }
        if (production && (!RequireHttpsMetadata || Authority.Scheme != Uri.UriSchemeHttps || PublicUrl.Scheme != Uri.UriSchemeHttps))
        {
            throw new InvalidOperationException("production requires HTTPS for the OIDC authority and public URL");
        }
        if (RequireHttpsMetadata)
        {
            // The issuer is what browsers see; discovery, tokens and keys may stay on the internal container network.
            if (Authority.Scheme != Uri.UriSchemeHttps)
            {
                throw new InvalidOperationException("HTTPS is required; set VIETSTAR_OIDC_REQUIRE_HTTPS_METADATA=0 only for local development");
            }
            Keycloak.KeycloakUrls.RequireSecureBackchannel(EffectiveMetadataUrl, "VIETSTAR_OIDC_METADATA_URL");
            Keycloak.KeycloakUrls.RequireSecureBackchannel(InternalUrl, "VIETSTAR_KEYCLOAK_INTERNAL_URL");
        }
        if (RefreshInterval < TimeSpan.FromSeconds(1) || RequestTimeout < TimeSpan.FromMilliseconds(100))
        {
            throw new InvalidOperationException("invalid OIDC refresh interval or request timeout");
        }
        _ = KeycloakRealm;
        return this;
    }

    private static Uri Absolute(string value, string name) => Keycloak.KeycloakUrls.Absolute(value, name);
}
