using Vietstar.Database;

namespace Vietstar.Identity.Keycloak;

/// <summary>
/// What provisioning needs (server, worker and admin CLI): the issuer accounts are linked under, where Keycloak is
/// reached from the host, and the <c>vietstar-provisioner</c> service-account credentials. Unlike the relying-party
/// settings it needs no client secret of the browser client.
/// </summary>
public sealed record KeycloakProvisioningOptions
{
    /// <summary>The issuer, e.g. <c>https://host/auth/realms/vietstar</c>; identities are linked under it.</summary>
    public required Uri Authority { get; init; }

    /// <summary>Keycloak's base on the internal network (e.g. <c>http://keycloak:8080/auth/</c>); defaults to the issuer's host.</summary>
    public Uri? InternalUrl { get; init; }

    public string ClientId { get; init; } = "vietstar-provisioner";

    public required string ClientSecret { get; init; }

    public TimeSpan RequestTimeout { get; init; } = TimeSpan.FromSeconds(5);

    /// <summary>The <c>execute-actions-email</c> link lifetime for newly provisioned accounts.</summary>
    public TimeSpan ActionsLinkLifespan { get; init; } = TimeSpan.FromHours(72);

    public string Issuer => Authority.AbsoluteUri.TrimEnd('/');

    public KeycloakAdminOptions Admin
    {
        get
        {
            var (server, realm) = KeycloakUrls.Split(Authority, InternalUrl);
            return new KeycloakAdminOptions(server, realm, ClientId, ClientSecret, RequestTimeout);
        }
    }

    /// <summary>
    /// The provisioning settings, or null when <c>VIETSTAR_OIDC_AUTHORITY</c> is unset (development without Keycloak).
    /// With an authority the provisioner secret is required: without it identity events would never reach Keycloak.
    /// </summary>
    public static KeycloakProvisioningOptions? FromEnvironment(bool production)
    {
        if (Settings.Read("VIETSTAR_OIDC_AUTHORITY") is not { } authority)
        {
            return production ? throw new InvalidOperationException("VIETSTAR_OIDC_AUTHORITY is required in production") : null;
        }
        if (production && Environment.GetEnvironmentVariable("VIETSTAR_KEYCLOAK_PROVISIONER_SECRET") is { Length: > 0 })
        {
            throw new InvalidOperationException("in production the provisioner secret must come from VIETSTAR_KEYCLOAK_PROVISIONER_SECRET_FILE");
        }
        var options = new KeycloakProvisioningOptions
        {
            Authority = KeycloakUrls.Absolute(authority, "VIETSTAR_OIDC_AUTHORITY"),
            InternalUrl = KeycloakUrls.InternalFromEnvironment(),
            ClientId = Settings.Read("VIETSTAR_KEYCLOAK_PROVISIONER_CLIENT_ID") ?? "vietstar-provisioner",
            ClientSecret = Settings.Read("VIETSTAR_KEYCLOAK_PROVISIONER_SECRET")
                ?? throw new InvalidOperationException("VIETSTAR_KEYCLOAK_PROVISIONER_SECRET(_FILE) is required with VIETSTAR_OIDC_AUTHORITY"),
        };
        return options.Validate(production);
    }

    public KeycloakProvisioningOptions Validate(bool production)
    {
        if (string.IsNullOrWhiteSpace(ClientId) || string.IsNullOrWhiteSpace(ClientSecret))
        {
            throw new InvalidOperationException("the provisioner client id and secret are required");
        }
        if (production)
        {
            KeycloakUrls.RequireHttps(Authority, "VIETSTAR_OIDC_AUTHORITY");
            KeycloakUrls.RequireSecureBackchannel(InternalUrl, "VIETSTAR_KEYCLOAK_INTERNAL_URL");
        }
        _ = Admin;
        return this;
    }
}

/// <summary>URL rules shared by the relying party and provisioning.</summary>
public static class KeycloakUrls
{
    /// <summary>
    /// Keycloak's server base and realm from the issuer <c>{base}/realms/{realm}</c>; the base is replaced by
    /// <paramref name="internalUrl"/> when the host reaches Keycloak over the internal network.
    /// </summary>
    public static (Uri Server, string Realm) Split(Uri authority, Uri? internalUrl)
    {
        ArgumentNullException.ThrowIfNull(authority);
        var path = authority.AbsolutePath.TrimEnd('/');
        var marker = path.LastIndexOf("/realms/", StringComparison.Ordinal);
        if (marker < 0)
        {
            throw new InvalidOperationException("VIETSTAR_OIDC_AUTHORITY must be a Keycloak realm URL (…/realms/<realm>)");
        }
        var server = internalUrl ?? new UriBuilder(authority) { Path = path[..marker] + "/" }.Uri;
        return (server, path[(marker + "/realms/".Length)..]);
    }

    /// <summary><c>VIETSTAR_KEYCLOAK_INTERNAL_URL</c> as a base URL ending in a slash, or null.</summary>
    public static Uri? InternalFromEnvironment()
    {
        if (Settings.Read("VIETSTAR_KEYCLOAK_INTERNAL_URL") is not { } raw)
        {
            return null;
        }
        var uri = Absolute(raw, "VIETSTAR_KEYCLOAK_INTERNAL_URL");
        if (!string.IsNullOrEmpty(uri.Query) || !string.IsNullOrEmpty(uri.Fragment))
        {
            throw new InvalidOperationException("VIETSTAR_KEYCLOAK_INTERNAL_URL must be a base URL without query or fragment");
        }
        return uri.AbsolutePath[^1] == '/' ? uri : new UriBuilder(uri) { Path = uri.AbsolutePath + "/" }.Uri;
    }

    /// <summary>
    /// Server-to-Keycloak traffic must use HTTPS, except to a single-label host name: a container alias that only
    /// resolves on the isolated container network (never an IP address, a dotted name or <c>localhost</c>).
    /// </summary>
    public static void RequireSecureBackchannel(Uri? uri, string name)
    {
        if (uri is null || uri.Scheme == Uri.UriSchemeHttps || IsContainerAlias(uri))
        {
            return;
        }
        throw new InvalidOperationException($"{name} must use HTTPS unless it names a container on the internal network (a host name without dots)");
    }

    public static void RequireHttps(Uri uri, string name)
    {
        ArgumentNullException.ThrowIfNull(uri);
        if (uri.Scheme != Uri.UriSchemeHttps)
        {
            throw new InvalidOperationException($"{name} must use HTTPS in production");
        }
    }

    public static bool IsContainerAlias(Uri uri)
    {
        ArgumentNullException.ThrowIfNull(uri);
        return uri.HostNameType == UriHostNameType.Dns && !uri.Host.Contains('.', StringComparison.Ordinal)
            && !string.Equals(uri.Host, "localhost", StringComparison.OrdinalIgnoreCase);
    }

    public static Uri Absolute(string value, string name) =>
        Uri.TryCreate(value, UriKind.Absolute, out var uri) && uri.Scheme is "https" or "http" && string.IsNullOrEmpty(uri.UserInfo)
            ? uri
            : throw new InvalidOperationException($"{name} must be an absolute http(s) URL");
}
