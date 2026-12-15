using Mediator;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Authentication.OpenIdConnect;
using Microsoft.Extensions.Options;
using Vietstar.Application;
using Vietstar.Identity.Features.GetProviderSession;
using Vietstar.Identity.Features.Logout;
using Vietstar.Identity.Sessions;
using Vietstar.SharedKernel;
using Vietstar.Transport.Grpc;

namespace Vietstar.Server.Identity;

/// <summary>
/// Browser endpoints of the Keycloak backend-for-frontend: <c>GET /api/auth/login</c>, <c>POST /api/auth/logout</c>,
/// <c>GET /api/auth/change-password</c> and <c>POST /api/auth/backchannel-logout</c> (the callback belongs to the
/// OpenID Connect handler). Every response is <c>no-store</c>.
/// </summary>
internal static partial class AuthEndpoints
{
    public const string KeycloakActionItem = "vietstar.kc_action";

    /// <summary>
    /// Marks the sign-in page a sign-out lands on. The web application announces the sign-out to its other tabs
    /// only there: earlier, a tab sent to sign in would still find Keycloak's SSO session and be signed in again.
    /// </summary>
    public const string SignedOutState = "signed-out";

    public const string SignedOutPage = "/login?state=" + SignedOutState;

    public static void Map(WebApplication app)
    {
        app.MapGet("/api/auth/login", Login);
        app.MapPost("/api/auth/logout", LogoutAsync).DisableAntiforgery();
        app.MapGet("/api/auth/change-password", ChangePasswordAsync);
        app.MapPost("/api/auth/backchannel-logout", (HttpContext http, BackchannelLogout logout) => logout.HandleAsync(http)).DisableAntiforgery();
    }

    /// <summary>Where a sign-in goes when Keycloak cannot be reached: the page explains it instead of a 500.</summary>
    public const string ProviderUnavailablePage = "/login?error=provider_unavailable";

    private static Task Login(HttpContext http, string? returnUrl, ILoggerFactory loggers) =>
        ChallengeAsync(http, new AuthenticationProperties { RedirectUri = ReturnUrl.Safe(returnUrl) }, loggers);

    /// <summary>
    /// Starts the OIDC challenge here rather than through a result, so that a Keycloak that cannot be reached (its
    /// discovery document or the pushed authorization request) sends the browser to an explanation. Staff access
    /// stays closed; nothing falls back to another way in.
    /// </summary>
    private static async Task ChallengeAsync(HttpContext http, AuthenticationProperties properties, ILoggerFactory loggers)
    {
        http.Response.Headers.CacheControl = "no-store";
        try
        {
            await http.ChallengeAsync(IdentityServer.Scheme, properties).ConfigureAwait(false);
        }
        catch (Exception error) when (!http.Response.HasStarted && ProviderUnreachable(error))
        {
            LogProviderUnreachable(loggers.CreateLogger(typeof(AuthEndpoints).FullName!), error.GetType().Name);
            http.Response.Clear();
            http.Response.Headers.CacheControl = "no-store";
            http.Response.Redirect(ProviderUnavailablePage);
        }
    }

    private static bool ProviderUnreachable(Exception error)
    {
        for (Exception? e = error; e is not null; e = e.InnerException)
        {
            if (e is HttpRequestException or IOException or TimeoutException or TaskCanceledException)
            {
                return true;
            }
        }
        return false;
    }

    [LoggerMessage(Level = LogLevel.Warning, Message = "sign-in not started: identity provider unreachable ({Error})")]
    private static partial void LogProviderUnreachable(ILogger logger, string error);

    [LoggerMessage(Level = LogLevel.Warning, Message = "sign-out refused: the session store is unavailable")]
    private static partial void LogSignOutUnavailable(ILogger logger);

    private static async Task<IResult> ChangePasswordAsync(HttpContext http, string? returnUrl, WebSecurity web, ISessionAuthenticator sessions, ILoggerFactory loggers)
    {
        http.Response.Headers.CacheControl = "no-store";
        if (await SessionOfAsync(http, web, sessions).ConfigureAwait(false) is null)
        {
            return Results.Redirect("/login");
        }
        var properties = new AuthenticationProperties { RedirectUri = ReturnUrl.Safe(returnUrl) };
        properties.Items[KeycloakActionItem] = "UPDATE_PASSWORD";
        return new ChallengeResult(properties, loggers);
    }

    private sealed class ChallengeResult(AuthenticationProperties properties, ILoggerFactory loggers) : IResult
    {
        public Task ExecuteAsync(HttpContext httpContext) => ChallengeAsync(httpContext, properties, loggers);
    }

    /// <summary>
    /// Ends the browser session: checks the Origin and the form's CSRF token, revokes the session (which also asks
    /// Keycloak, through the outbox, to end the SSO session), clears the cookie and sends the browser to Keycloak's
    /// end-session endpoint with <c>id_token_hint</c> so the SSO cookie goes too.
    /// The session is found without revalidating it at Keycloak, so signing out still revokes it while Keycloak is
    /// unreachable; Keycloak's SSO session then ends through the outbox once it answers again. A sign-out that cannot
    /// reach the database keeps the cookie and lands on the service-unavailable explanation: it never reports a
    /// sign-out that did not happen.
    /// </summary>
    private static async Task<IResult> LogoutAsync(
        HttpContext http, WebSecurity web, ISessionAuthenticator sessions, OidcOptions oidc, ProviderTokenProtector protector,
        IOptionsMonitor<OpenIdConnectOptions> handler, ILoggerFactory loggers)
    {
        http.Response.Headers.CacheControl = "no-store";
        if (!web.IsTrustedOrigin(http.Request.Headers.Origin.FirstOrDefault()) || !http.Request.HasFormContentType)
        {
            return Results.StatusCode(StatusCodes.Status403Forbidden);
        }
        var form = await http.Request.ReadFormAsync(http.RequestAborted).ConfigureAwait(false);
        var token = SecretToken.Parse(SessionCookie(http, web));
        if (token is not null && !token.CsrfMatches(form["csrf"].FirstOrDefault()))
        {
            return Results.StatusCode(StatusCodes.Status403Forbidden);
        }
        AuthenticatedSession? session;
        try
        {
            session = token is null ? null : await sessions.FindForSignOutAsync(token, SessionKind.Browser, http.RequestAborted).ConfigureAwait(false);
        }
        catch (VietstarException error) when (error.Code == ErrorCode.Infrastructure)
        {
            LogSignOutUnavailable(loggers.CreateLogger(typeof(AuthEndpoints).FullName!));
            return Results.Redirect(ProviderUnavailablePage);
        }
        http.Response.Headers.Append("set-cookie", web.ClearCookie());
        // An expired, revoked or unknown session only loses its cookie.
        if (session is null)
        {
            return Results.Redirect(SignedOutPage);
        }
        ProviderSession? provider;
        await using (var scope = http.RequestServices.CreateAsyncScope())
        {
            var context = new OperationContext(RequestId.Generate(), CorrelationId.Generate(), null, Actor.Principal(session.UserId)).WithSession(session.SessionId);
            scope.ServiceProvider.GetRequiredService<RequestContext>().Set(context);
            var sender = scope.ServiceProvider.GetRequiredService<ISender>();
            provider = await sender.Send(new GetProviderSession(), http.RequestAborted).ConfigureAwait(false);
            await sender.Send(new Logout(false), http.RequestAborted).ConfigureAwait(false);
        }
        var idToken = provider is null ? null : protector.Unprotect(provider.ProtectedTokens)?.IdToken;
        var endSession = await EndSessionEndpointAsync(handler, http.RequestAborted).ConfigureAwait(false);
        if (provider is null || endSession is null)
        {
            return Results.Redirect(SignedOutPage);
        }
        var query = new Dictionary<string, string?>
        {
            ["client_id"] = oidc.ClientId,
            ["post_logout_redirect_uri"] = oidc.PostLogoutRedirectUri.AbsoluteUri,
            // Keycloak returns it on the redirect: the landing tab then tells the others, once the SSO session is over.
            ["state"] = SignedOutState,
        };
        if (idToken is not null)
        {
            query["id_token_hint"] = idToken;
        }
        return Results.Redirect(Microsoft.AspNetCore.WebUtilities.QueryHelpers.AddQueryString(endSession, query));
    }

    private static async Task<string?> EndSessionEndpointAsync(IOptionsMonitor<OpenIdConnectOptions> handler, CancellationToken cancellationToken)
    {
        try
        {
            var configuration = await handler.Get(IdentityServer.Scheme).ConfigurationManager!.GetConfigurationAsync(cancellationToken).ConfigureAwait(false);
            return configuration.EndSessionEndpoint;
        }
        catch (InvalidOperationException)
        {
            // Keycloak unreachable: the local session is already revoked; the outbox ends the SSO session later.
            return null;
        }
    }

    internal static async Task<AuthenticatedSession?> SessionOfAsync(HttpContext http, WebSecurity web, ISessionAuthenticator sessions)
    {
        if (SecretToken.Parse(SessionCookie(http, web)) is not { } token)
        {
            return null;
        }
        try
        {
            return await sessions.AuthenticateAsync(token, SessionKind.Browser, ClientOf(http, web), http.RequestAborted).ConfigureAwait(false);
        }
        catch (VietstarException)
        {
            return null;
        }
    }

    private static string? SessionCookie(HttpContext http, WebSecurity web)
    {
        var values = http.Request.Headers.Cookie.OfType<string>()
            .SelectMany(static header => header.Split(';'))
            .Select(static pair => pair.Trim())
            .Where(pair => pair.StartsWith(web.CookieName + "=", StringComparison.Ordinal))
            .Take(2)
            .ToList();
        return values.Count == 1 ? values[0][(web.CookieName.Length + 1)..] : null;
    }

    private static ClientInfo ClientOf(HttpContext http, WebSecurity web)
    {
        var address = web.ClientAddress(http.Connection.RemoteIpAddress, http.Request.Headers["x-forwarded-for"].OfType<string>());
        var agent = new string(http.Request.Headers.UserAgent.ToString().Where(static c => !char.IsControl(c)).Take(256).ToArray());
        return new ClientInfo(agent, address);
    }
}
