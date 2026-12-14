using System.Net;
using Grpc.Core;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.Primitives;
using Vietstar.Application;
using Vietstar.Identity.Sessions;
using Vietstar.SharedKernel;

namespace Vietstar.Transport.Grpc;

/// <summary>Whether a cookie-authenticated call needs the CSRF header.</summary>
public enum Csrf
{
    Required,
    /// <summary>Reads that return the CSRF token itself; Origin is still enforced.</summary>
    Exempt,
}

/// <summary>An authenticated caller. The token is needed by session RPCs (CSRF token, sign-out).</summary>
public sealed record Caller(OperationContext Context, TransportKind Transport, SecretToken Token, ClientInfo Client, AuthenticatedSession Session);

/// <summary>
/// Authenticates every RPC and establishes the request's <see cref="OperationContext"/>: session cookies over
/// gRPC-Web only, bearer tokens over native gRPC only, never both. Cookie calls must come from a trusted Origin
/// and carry the session's CSRF token unless exempt. Every failure is UNAUTHENTICATED except an untrusted
/// Origin or a missing CSRF token, which are PERMISSION_DENIED (legacy semantics).
/// </summary>
public sealed class CallerAuthenticator(WebSecurity web, ISessionAuthenticator sessions, RequestContext requestContext)
{
    public async Task<Caller> CallerAsync(ServerCallContext call, Csrf csrf)
    {
        ArgumentNullException.ThrowIfNull(call);
        var caller = await ResolveAsync(call.GetHttpContext(), csrf, call.CancellationToken).ConfigureAwait(false);
        requestContext.Set(caller.Context);
        return caller;
    }

    /// <summary>
    /// Authenticates without establishing the request context: admission uses it to refuse uploads before
    /// their body is read; the service authenticates again.
    /// </summary>
    public async Task<Caller> ResolveAsync(HttpContext http, Csrf csrf, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(http);
        var transport = TransportOf(http);
        var bearer = Bearer(http.Request.Headers);
        var cookiePresent = HasAnySessionCookie(http.Request.Headers);
        string? raw;
        SessionKind kind;
        switch (transport, bearer, cookiePresent)
        {
            case (_, not null, true):
                throw Fail(ErrorCode.Unauthenticated);
            case (TransportKind.Web, null, true):
                RequireTrustedOrigin(http);
                raw = Cookie(http.Request.Headers);
                kind = SessionKind.Browser;
                break;
            case (TransportKind.Native, not null, false):
                raw = bearer;
                kind = SessionKind.Native;
                break;
            default:
                throw Fail(ErrorCode.Unauthenticated);
        }
        var token = SecretToken.Parse(raw) ?? throw Fail(ErrorCode.Unauthenticated);
        if (kind == SessionKind.Browser && csrf == Csrf.Required && !token.CsrfMatches(http.Request.Headers[WebSecurity.CsrfHeader].FirstOrDefault()))
        {
            throw Fail(ErrorCode.PermissionDenied);
        }
        var client = Client(http);
        var session = await sessions.AuthenticateAsync(token, kind, client, cancellationToken).ConfigureAwait(false)
            ?? throw Fail(ErrorCode.Unauthenticated);
        var context = NewContext(http, Actor.Principal(session.UserId)).WithSession(session.SessionId);
        return new Caller(context, transport, token, client, session);
    }

    /// <summary>For public calls. Browser calls must still come from a trusted Origin; native calls may not carry cookies.</summary>
    public OperationContext Anonymous(ServerCallContext call)
    {
        ArgumentNullException.ThrowIfNull(call);
        var http = call.GetHttpContext();
        var transport = TransportOf(http);
        if (transport == TransportKind.Web)
        {
            if (Bearer(http.Request.Headers) is not null)
            {
                throw Fail(ErrorCode.Unauthenticated);
            }
            RequireTrustedOrigin(http);
        }
        else if (HasAnySessionCookie(http.Request.Headers))
        {
            throw Fail(ErrorCode.Unauthenticated);
        }
        var context = NewContext(http, Actor.Anonymous);
        requestContext.Set(context);
        return context;
    }

    /// <summary>The browser session behind a plain HTTP GET (media of drafts). No CSRF: the request changes nothing.</summary>
    public async Task<OperationContext?> BrowserContextAsync(HttpContext http)
    {
        ArgumentNullException.ThrowIfNull(http);
        string? raw;
        try
        {
            raw = Cookie(http.Request.Headers);
        }
        catch (RpcException)
        {
            return null;
        }
        if (SecretToken.Parse(raw) is not { } token)
        {
            return null;
        }
        var session = await sessions.AuthenticateAsync(token, SessionKind.Browser, Client(http), http.RequestAborted).ConfigureAwait(false);
        if (session is null)
        {
            return null;
        }
        var context = NewContext(http, Actor.Principal(session.UserId)).WithSession(session.SessionId);
        requestContext.Set(context);
        return context;
    }

    public ClientInfo Client(HttpContext http)
    {
        ArgumentNullException.ThrowIfNull(http);
        var address = web.ClientAddress(http.Connection.RemoteIpAddress, http.Request.Headers["x-forwarded-for"].OfType<string>());
        var agent = new string(http.Request.Headers.UserAgent.ToString().Where(static c => !char.IsControl(c)).Take(256).ToArray());
        return new ClientInfo(agent, address);
    }

    private void RequireTrustedOrigin(HttpContext http)
    {
        if (!web.IsTrustedOrigin(http.Request.Headers.Origin.FirstOrDefault()))
        {
            throw Fail(ErrorCode.PermissionDenied);
        }
    }

    /// <summary>The session cookie value; duplicate session cookies are ambiguous and rejected.</summary>
    private string? Cookie(IHeaderDictionary headers)
    {
        var values = CookieValues(headers, web.CookieName).Take(2).ToList();
        return values.Count switch
        {
            0 => null,
            1 => values[0],
            _ => throw Fail(ErrorCode.Unauthenticated),
        };
    }

    private static bool HasAnySessionCookie(IHeaderDictionary headers) =>
        CookieValues(headers, WebSecurity.SecureCookie).Any() || CookieValues(headers, WebSecurity.DevelopmentCookie).Any();

    internal static IEnumerable<string> CookieValues(IHeaderDictionary headers, string name) =>
        headers.Cookie.OfType<string>()
            .SelectMany(static header => header.Split(';'))
            .Select(static pair => pair.Trim())
            .Where(pair => pair.Length > name.Length && pair[name.Length] == '=' && pair.StartsWith(name, StringComparison.Ordinal))
            .Select(pair => pair[(name.Length + 1)..]);

    internal static string? Bearer(IHeaderDictionary headers)
    {
        StringValues values = headers.Authorization;
        if (values.Count == 0)
        {
            return null;
        }
        if (values.Count > 1 || values[0] is not { } value || !value.StartsWith("Bearer ", StringComparison.Ordinal))
        {
            throw Fail(ErrorCode.Unauthenticated);
        }
        return value["Bearer ".Length..].Trim();
    }

    private static TransportKind TransportOf(HttpContext http) =>
        // Requests that bypassed the marker are treated as native.
        http.Features.Get<TransportFeature>()?.Kind ?? TransportKind.Native;

    private static OperationContext NewContext(HttpContext http, Actor actor)
    {
        var correlation = Guid.TryParse(http.Request.Headers["x-correlation-id"].FirstOrDefault(), out var id) && UuidV7.IsValid(id)
            ? CorrelationId.From(id)
            : CorrelationId.Generate();
        return new OperationContext(RequestId.Generate(), correlation, null, actor);
    }

    private static RpcException Fail(ErrorCode code) => GrpcErrors.ToRpcException(code);
}

/// <summary>Parses the proxies setting: CIDR ranges or single addresses.</summary>
public static class TrustedProxies
{
    public static IReadOnlyList<IPNetwork> Parse(IEnumerable<string> values) =>
        values.Select(static v => v.Contains('/', StringComparison.Ordinal)
                ? IPNetwork.TryParse(v, out var network) ? network : throw new InvalidOperationException("VIETSTAR_TRUSTED_PROXIES must list addresses or CIDR ranges")
                : IPAddress.TryParse(v, out var address) ? new IPNetwork(address, address.AddressFamily == global::System.Net.Sockets.AddressFamily.InterNetwork ? 32 : 128)
                : throw new InvalidOperationException("VIETSTAR_TRUSTED_PROXIES must list addresses or CIDR ranges"))
            .ToList();
}
