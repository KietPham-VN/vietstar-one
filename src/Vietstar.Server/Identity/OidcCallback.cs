using System.Globalization;
using Mediator;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Authentication.OpenIdConnect;
using Vietstar.Application;
using Vietstar.Identity.Features.CompleteOidcLogin;
using Vietstar.Identity.Sessions;
using Vietstar.SharedKernel;
using Vietstar.Transport.Grpc;

namespace Vietstar.Server.Identity;

/// <summary>
/// The end of the authorization-code flow. The handler has already checked state (correlation cookie), PKCE,
/// the ID token signature, issuer, audience, lifetime and nonce. Here the (issuer, subject) pair is mapped to a
/// provisioned account (never by email), a browser session is created, the provider tokens are stored protected,
/// and only the session cookie reaches the browser.
/// </summary>
internal sealed partial class OidcCallback(
    IServiceScopeFactory scopes, WebSecurity web, ProviderTokenProtector protector, IClock clock, ILogger<OidcCallback> logger)
{
    public const string FailedPage = "/login?error=sign_in_failed";
    public const string UnavailablePage = "/login?error=" + OidcLoginResult.AccountUnavailable;

    public async Task CompleteAsync(TokenValidatedContext context)
    {
        var http = context.HttpContext;
        http.Response.Headers.CacheControl = "no-store";
        var subject = context.Principal?.FindFirst("sub")?.Value;
        var issuer = context.SecurityToken?.Issuer;
        var response = context.TokenEndpointResponse;
        // The handler does not enforce the nonce in the code flow when its cookie is missing: require the ID token's
        // nonce to match the one this browser was given.
        var nonce = context.SecurityToken?.Payload.Nonce;
        if (string.IsNullOrEmpty(nonce) || !string.Equals(nonce, context.Nonce, StringComparison.Ordinal))
        {
            Redirect(context, FailedPage);
            return;
        }
        if (string.IsNullOrEmpty(subject) || string.IsNullOrEmpty(issuer) || response is null || string.IsNullOrEmpty(response.RefreshToken))
        {
            Redirect(context, FailedPage);
            return;
        }
        var expiresIn = int.TryParse(response.ExpiresIn, NumberStyles.None, CultureInfo.InvariantCulture, out var seconds) ? seconds : 60;
        var command = new CompleteOidcLogin(
            issuer,
            subject,
            context.Principal?.FindFirst("sid")?.Value,
            protector.Protect(new ProviderTokens(response.RefreshToken, response.IdToken)),
            clock.UtcNow.AddSeconds(Math.Clamp(expiresIn, 1, 86_400)),
            ClientOf(http));
        OidcLoginResult result;
        try
        {
            await using var scope = scopes.CreateAsyncScope();
            scope.ServiceProvider.GetRequiredService<RequestContext>().Set(IdentityServices.BffContext());
            result = await scope.ServiceProvider.GetRequiredService<ISender>().Send(command, http.RequestAborted).ConfigureAwait(false);
        }
        catch (VietstarException error)
        {
            LogFailed(logger, error.Code);
            Redirect(context, FailedPage);
            return;
        }
        if (result.Session is not { } session)
        {
            Redirect(context, UnavailablePage);
            return;
        }
        http.Response.Headers.Append("set-cookie", web.SessionCookie(session.Token.Value, session.AbsoluteExpiresAt - clock.UtcNow));
        Redirect(context, ReturnUrl.Safe(context.Properties?.RedirectUri));
    }

    public static Task FailAsync(RemoteFailureContext context)
    {
        // Invalid or missing state, nonce or code, PKCE failures and provider errors all end here.
        context.Response.Headers.CacheControl = "no-store";
        context.Response.Redirect(FailedPage);
        context.HandleResponse();
        return Task.CompletedTask;
    }

    public static Task DeniedAsync(AccessDeniedContext context)
    {
        context.Response.Headers.CacheControl = "no-store";
        context.Response.Redirect(FailedPage);
        context.HandleResponse();
        return Task.CompletedTask;
    }

    private ClientInfo ClientOf(HttpContext http)
    {
        var address = web.ClientAddress(http.Connection.RemoteIpAddress, http.Request.Headers["x-forwarded-for"].OfType<string>());
        var agent = new string(http.Request.Headers.UserAgent.ToString().Where(static c => !char.IsControl(c)).Take(256).ToArray());
        return new ClientInfo(agent, address);
    }

    private static void Redirect(TokenValidatedContext context, string target)
    {
        context.Response.Redirect(target);
        context.HandleResponse();
    }

    [LoggerMessage(Level = LogLevel.Warning, Message = "sign-in callback failed: {Code}")]
    private static partial void LogFailed(ILogger logger, ErrorCode code);
}
