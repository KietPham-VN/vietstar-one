using System.Diagnostics.CodeAnalysis;
using System.Text.Json;
using Mediator;
using Microsoft.AspNetCore.Authentication.OpenIdConnect;
using Microsoft.Extensions.Options;
using Microsoft.IdentityModel.JsonWebTokens;
using Microsoft.IdentityModel.Tokens;
using Vietstar.Application;
using Vietstar.Identity.Features.CompleteOidcLogin;
using Vietstar.Identity.Features.EndProviderSession;
using Vietstar.Identity.Sessions;
using Vietstar.SharedKernel;

namespace Vietstar.Server.Identity;

/// <summary>
/// OpenID Connect Back-Channel Logout 1.0 receiver. The logout token must be signed by a key from the provider's
/// JWKS and carry our issuer and client as audience, a recent <c>iat</c>, an unexpired <c>exp</c> when present,
/// the back-channel logout event, a <c>jti</c>, a <c>sid</c> or <c>sub</c>, and no <c>nonce</c>. A replayed
/// <c>jti</c> is refused. The bound sessions (by <c>sid</c>, else every session of the subject) are revoked at once.
/// </summary>
internal sealed partial class BackchannelLogout(
    IOptionsMonitor<OpenIdConnectOptions> handler, OidcOptions oidc, IServiceScopeFactory scopes, IClock clock, ILogger<BackchannelLogout> logger)
{
    [SuppressMessage("Security", "S5332", Justification = "The OpenID Connect event type is a name the specification fixes, not an address anything connects to.")]
    public const string LogoutEvent = "http://schemas.openid.net/event/backchannel-logout";
    private static readonly TimeSpan MaxAge = TimeSpan.FromMinutes(5);
    private readonly JsonWebTokenHandler _tokens = new() { MapInboundClaims = false };

    public async Task<IResult> HandleAsync(HttpContext http)
    {
        ArgumentNullException.ThrowIfNull(http);
        http.Response.Headers.CacheControl = "no-store";
        if (!http.Request.HasFormContentType)
        {
            return Results.BadRequest();
        }
        var form = await http.Request.ReadFormAsync(http.RequestAborted).ConfigureAwait(false);
        if (form["logout_token"] is not [{ Length: > 0 and < 16_384 } raw])
        {
            return Results.BadRequest();
        }
        EndProviderSession? command;
        try
        {
            command = await ValidateAsync(raw, http.RequestAborted).ConfigureAwait(false);
        }
        catch (InvalidOperationException)
        {
            // The JWKS could not be fetched: the provider retries a failed delivery.
            return Results.StatusCode(StatusCodes.Status503ServiceUnavailable);
        }
        if (command is null)
        {
            LogRejected(logger);
            return Results.BadRequest();
        }
        await using var scope = scopes.CreateAsyncScope();
        scope.ServiceProvider.GetRequiredService<RequestContext>().Set(IdentityServices.BffContext());
        var outcome = await scope.ServiceProvider.GetRequiredService<ISender>().Send(command, http.RequestAborted).ConfigureAwait(false);
        if (outcome == LogoutTokenOutcome.Replayed)
        {
            LogReplayed(logger);
            return Results.BadRequest();
        }
        return Results.Ok();
    }

    internal async Task<EndProviderSession?> ValidateAsync(string raw, CancellationToken cancellationToken)
    {
        var configuration = await handler.Get(IdentityServer.Scheme).ConfigurationManager!.GetConfigurationAsync(cancellationToken).ConfigureAwait(false);
        var parameters = new TokenValidationParameters
        {
            ValidIssuer = oidc.Issuer,
            ValidAudience = oidc.ClientId,
            IssuerSigningKeys = configuration.SigningKeys,
            RequireSignedTokens = true,
            ValidateIssuerSigningKey = true,
            // exp is optional for logout tokens; when present it is checked below.
            ValidateLifetime = false,
            RequireExpirationTime = false,
            ClockSkew = TimeSpan.FromSeconds(30),
            ValidAlgorithms = [SecurityAlgorithms.RsaSha256, SecurityAlgorithms.RsaSsaPssSha256, SecurityAlgorithms.EcdsaSha256],
        };
        var result = await _tokens.ValidateTokenAsync(raw, parameters).ConfigureAwait(false);
        if (!result.IsValid || result.SecurityToken is not JsonWebToken token)
        {
            return null;
        }
        if (ExpiresAt(token, clock.UtcNow, parameters.ClockSkew) is not { } expiresAt)
        {
            return null;
        }
        if (token.TryGetPayloadValue<object>("nonce", out _) || !HasLogoutEvent(token))
        {
            return null;
        }
        var jti = token.TryGetPayloadValue<string>("jti", out var id) ? id : null;
        var sid = token.TryGetPayloadValue<string>("sid", out var s) && s.Length > 0 ? s : null;
        var sub = token.TryGetPayloadValue<string>("sub", out var u) && u.Length > 0 ? u : null;
        if (string.IsNullOrEmpty(jti) || jti.Length > 255 || (sid is null && sub is null) || sid?.Length > 255 || sub?.Length > 255)
        {
            return null;
        }
        return new EndProviderSession(oidc.Issuer, jti, expiresAt, sid, sub);
    }

    /// <summary>When the token's replay record may expire; null when it was issued in the future, too long ago, or has expired.</summary>
    private static DateTimeOffset? ExpiresAt(JsonWebToken token, DateTimeOffset now, TimeSpan skew)
    {
        if (!token.TryGetPayloadValue<long>("iat", out var iatSeconds))
        {
            return null;
        }
        var issuedAt = DateTimeOffset.FromUnixTimeSeconds(iatSeconds);
        if (issuedAt > now + skew || issuedAt < now - MaxAge)
        {
            return null;
        }
        var expiresAt = issuedAt + MaxAge;
        if (!token.TryGetPayloadValue<long>("exp", out var expSeconds))
        {
            return expiresAt;
        }
        var exp = DateTimeOffset.FromUnixTimeSeconds(expSeconds);
        if (exp + skew < now)
        {
            return null;
        }
        return exp > expiresAt ? exp : expiresAt;
    }

    private static bool HasLogoutEvent(JsonWebToken token)
    {
        if (!token.TryGetPayloadValue<JsonElement>("events", out var events) || events.ValueKind != JsonValueKind.Object)
        {
            return false;
        }
        return events.TryGetProperty(LogoutEvent, out var member) && member.ValueKind == JsonValueKind.Object;
    }

    [LoggerMessage(Level = LogLevel.Warning, Message = "back-channel logout token rejected")]
    private static partial void LogRejected(ILogger logger);

    [LoggerMessage(Level = LogLevel.Warning, Message = "back-channel logout token replayed")]
    private static partial void LogReplayed(ILogger logger);
}
