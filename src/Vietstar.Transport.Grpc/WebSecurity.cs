using System.Net;
using Microsoft.AspNetCore.Http;
using Vietstar.Identity.Sessions;

namespace Vietstar.Transport.Grpc;

/// <summary>Browser cookie policy.</summary>
public enum CookieMode
{
    /// <summary><c>__Host-vietstar_session</c>: Secure, HttpOnly, SameSite=Lax, Path=/, no Domain.</summary>
    Secure,
    /// <summary><c>vietstar_session</c> without Secure, for plain-HTTP loopback development only.</summary>
    InsecureLoopbackDevelopment,
}

/// <summary>
/// Trusted origins, cookie policy and trusted reverse proxies, validated exactly like the legacy
/// <c>WebSecurity</c>. Browsers authenticate with the session cookie over gRPC-Web only and must come from a
/// trusted Origin.
/// </summary>
public sealed class WebSecurity
{
    public const string SecureCookie = "__Host-vietstar_session";
    public const string DevelopmentCookie = "vietstar_session";
    public const string CsrfHeader = "x-vietstar-csrf";

    private readonly IReadOnlyList<IPNetwork> _trustedProxies;

    public WebSecurity(IReadOnlyList<string> trustedOrigins, CookieMode cookie, IReadOnlyList<IPNetwork> trustedProxies)
    {
        ArgumentNullException.ThrowIfNull(trustedOrigins);
        if (trustedOrigins.Count == 0)
        {
            throw new InvalidOperationException("at least one trusted origin is required");
        }
        foreach (var origin in trustedOrigins)
        {
            var separator = origin.IndexOf("://", StringComparison.Ordinal);
            if (separator < 0)
            {
                throw new InvalidOperationException("trusted origins must be scheme://host[:port]");
            }
            var scheme = origin[..separator];
            var authority = origin[(separator + 3)..];
            var valid = scheme is "http" or "https" && authority.Length > 0
                && authority.IndexOfAny(['/', '*', '?', '#', '@', ' ']) < 0
                && string.Equals(origin.ToLowerInvariant(), origin, StringComparison.Ordinal);
            if (!valid)
            {
                throw new InvalidOperationException("trusted origins must be lowercase scheme://host[:port] without wildcards");
            }
            if (scheme == "http" && !IsLoopbackAuthority(authority))
            {
                throw new InvalidOperationException("plain-HTTP trusted origins must be loopback");
            }
            if (cookie == CookieMode.InsecureLoopbackDevelopment && scheme != "http")
            {
                throw new InvalidOperationException("insecure development cookies require only plain-HTTP loopback origins");
            }
        }
        TrustedOrigins = trustedOrigins;
        Cookie = cookie;
        _trustedProxies = trustedProxies;
    }

    public IReadOnlyList<string> TrustedOrigins { get; }
    public CookieMode Cookie { get; }
    public string CookieName => Cookie == CookieMode.Secure ? SecureCookie : DevelopmentCookie;

    public bool IsTrustedOrigin(string? origin) =>
        origin is not null && TrustedOrigins.Contains(origin, StringComparer.Ordinal);

    /// <summary>Refuses development cookies and non-https or loopback origins in production.</summary>
    public void RequireProduction()
    {
        if (Cookie != CookieMode.Secure)
        {
            throw new InvalidOperationException("production requires Secure session cookies");
        }
        foreach (var origin in TrustedOrigins)
        {
            if (!origin.StartsWith("https://", StringComparison.Ordinal))
            {
                throw new InvalidOperationException("production trusted origins must be https");
            }
            var authority = origin["https://".Length..];
            if (IsLoopbackAuthority(authority) || Host(authority).EndsWith(".localhost", StringComparison.Ordinal))
            {
                throw new InvalidOperationException("production trusted origins must not be loopback hosts");
            }
        }
    }

    /// <summary>The client recorded with a session: its address (see <see cref="ClientAddress"/>) and a sanitized user agent.</summary>
    public ClientInfo Client(HttpContext http)
    {
        ArgumentNullException.ThrowIfNull(http);
        var address = ClientAddress(http.Connection.RemoteIpAddress, http.Request.Headers["x-forwarded-for"].OfType<string>());
        var agent = new string(http.Request.Headers.UserAgent.ToString().Where(static c => !char.IsControl(c)).Take(256).ToArray());
        return new ClientInfo(agent, address);
    }

    /// <summary>The values of every cookie named <paramref name="name"/> in the request.</summary>
    public static IEnumerable<string> CookieValues(IHeaderDictionary headers, string name)
    {
        ArgumentNullException.ThrowIfNull(headers);
        return headers.Cookie.OfType<string>()
            .SelectMany(static header => header.Split(';'))
            .Select(static pair => pair.Trim())
            .Where(pair => pair.Length > name.Length && pair[name.Length] == '=' && pair.StartsWith(name, StringComparison.Ordinal))
            .Select(pair => pair[(name.Length + 1)..]);
    }

    /// <summary>
    /// The peer, or the client named by a trusted proxy: X-Forwarded-For is read only when the peer is a trusted
    /// proxy, taking the rightmost address that is not itself trusted; an unparseable hop ends the walk.
    /// </summary>
    public IPAddress? ClientAddress(IPAddress? peer, IEnumerable<string> forwarded)
    {
        if (peer is null)
        {
            return null;
        }
        if (peer.IsIPv4MappedToIPv6)
        {
            peer = peer.MapToIPv4();
        }
        if (!IsTrustedProxy(peer))
        {
            return peer;
        }
        var hops = forwarded.SelectMany(static v => v.Split(',')).ToList();
        for (var i = hops.Count - 1; i >= 0; i--)
        {
            if (!IPAddress.TryParse(hops[i].Trim(), out var hop))
            {
                break;
            }
            if (!IsTrustedProxy(hop))
            {
                return hop;
            }
        }
        return peer;
    }

    /// <summary>SameSite=Lax: links from email keep the user signed in; cross-site POSTs carry no cookie.</summary>
    public string SessionCookie(string token, TimeSpan lifetime) => $"{CookieName}={token}; {Attributes((long)lifetime.TotalSeconds)}";

    public string ClearCookie() => $"{CookieName}=; {Attributes(0)}";

    private string Attributes(long maxAge) =>
        $"Max-Age={maxAge}; Path=/; HttpOnly; SameSite=Lax{(Cookie == CookieMode.Secure ? "; Secure" : string.Empty)}";

    /// <summary>True when the direct peer is a configured trusted proxy.</summary>
    public bool IsFromTrustedProxy(IPAddress? peer) => peer is not null && IsTrustedProxy(peer);

    private bool IsTrustedProxy(IPAddress address) => _trustedProxies.Any(network => network.Contains(address));

    internal static string Host(string authority)
    {
        if (authority.StartsWith('[', StringComparison.Ordinal))
        {
            var end = authority.IndexOf(']', StringComparison.Ordinal);
            return end < 0 ? string.Empty : authority[1..end];
        }
        var colon = authority.IndexOf(':', StringComparison.Ordinal);
        return colon < 0 ? authority : authority[..colon];
    }

    internal static bool IsLoopbackAuthority(string authority)
    {
        var host = Host(authority);
        return host == "localhost" || (IPAddress.TryParse(host, out var ip) && IPAddress.IsLoopback(ip));
    }
}
