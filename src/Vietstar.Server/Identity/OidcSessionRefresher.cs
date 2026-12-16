using System.Collections.Concurrent;
using System.Net;
using System.Text.Json;
using Microsoft.AspNetCore.Authentication.OpenIdConnect;
using Microsoft.Extensions.Options;
using Mediator;
using Vietstar.Identity.Features.CompleteOidcLogin;
using Vietstar.Identity.Features.EndRefusedSession;
using Vietstar.Identity.Sessions;
using Vietstar.SharedKernel;

namespace Vietstar.Server.Identity;

/// <summary>
/// Fail-closed revalidation of browser sessions bound to a Keycloak login. When the stored access-token lifetime has
/// passed, the refresh token is redeemed: success extends the binding, <c>invalid_grant</c> (user disabled, logged
/// out or session expired at Keycloak) revokes the session at once, and an unreachable Keycloak makes the request
/// fail with UNAVAILABLE. Attempts are serialized per session in-process and claimed in PostgreSQL across
/// instances (<see cref="ProviderSessionStore"/>); a failed attempt blocks further attempts of that session for
/// <see cref="OidcOptions.RefreshInterval"/>. Revocation goes through the audited <see cref="EndRefusedSession"/> command.
/// </summary>
internal sealed partial class OidcSessionRefresher(
    ProviderSessionStore store, IServiceScopeFactory scopes, OidcOptions oidc, IOptionsMonitor<OpenIdConnectOptions> handlerOptions, IHttpClientFactory http,
    ProviderTokenProtector protector, ILogger<OidcSessionRefresher> logger) : IIdentityProviderSessions
{
    public const string HttpClientName = "vietstar-oidc";

    private readonly ConcurrentDictionary<Guid, SemaphoreSlim> _gates = new();
    private readonly ConcurrentDictionary<Guid, DateTimeOffset> _blockedUntil = new();

    public async Task<bool> RevalidateAsync(Guid sessionId, CancellationToken cancellationToken)
    {
        if (_blockedUntil.TryGetValue(sessionId, out var blocked))
        {
            if (DateTimeOffset.UtcNow < blocked)
            {
                throw Unavailable(null);
            }
            _blockedUntil.TryRemove(new KeyValuePair<Guid, DateTimeOffset>(sessionId, blocked));
        }
        var gate = _gates.GetOrAdd(sessionId, static _ => new SemaphoreSlim(1, 1));
        await gate.WaitAsync(cancellationToken).ConfigureAwait(false);
        try
        {
            var deadline = DateTimeOffset.UtcNow + oidc.RequestTimeout + TimeSpan.FromSeconds(1);
            while (true)
            {
                if (await store.ClaimAsync(sessionId, oidc.RequestTimeout + TimeSpan.FromSeconds(2), cancellationToken).ConfigureAwait(false) is { } protectedTokens)
                {
                    return await RefreshAsync(sessionId, protectedTokens, cancellationToken).ConfigureAwait(false);
                }
                switch (await store.StateAsync(sessionId, cancellationToken).ConfigureAwait(false))
                {
                    case ProviderSessionState.Fresh:
                        return true;
                    case ProviderSessionState.Ended:
                        return false;
                    case ProviderSessionState.Claimed when DateTimeOffset.UtcNow < deadline:
                        // Another instance is refreshing this session (or recently failed to): wait for its outcome.
                        await Task.Delay(100, cancellationToken).ConfigureAwait(false);
                        break;
                    default:
                        throw Unavailable(null);
                }
            }
        }
        finally
        {
            gate.Release();
            if (gate.CurrentCount == 1)
            {
                _gates.TryRemove(new KeyValuePair<Guid, SemaphoreSlim>(sessionId, gate));
            }
        }
    }

    private async Task<bool> RefreshAsync(Guid sessionId, string protectedTokens, CancellationToken cancellationToken)
    {
        if (protector.Unprotect(protectedTokens) is not { RefreshToken: { Length: > 0 } refreshToken } tokens)
        {
            // The key ring no longer opens the binding: the session cannot be revalidated, so it ends.
            await RevokeAsync(sessionId).ConfigureAwait(false);
            return false;
        }
        TokenResult result;
        try
        {
            result = await RedeemAsync(refreshToken, cancellationToken).ConfigureAwait(false);
        }
        catch (Exception error) when (error is HttpRequestException or TaskCanceledException or JsonException or InvalidOperationException
                                      && !cancellationToken.IsCancellationRequested)
        {
            await BlockAsync(sessionId).ConfigureAwait(false);
            LogUnreachable(logger, error.GetType().Name);
            throw Unavailable(error);
        }
        switch (result.Outcome)
        {
            case TokenOutcome.Refreshed:
                var next = tokens with { RefreshToken = result.RefreshToken ?? tokens.RefreshToken, IdToken = result.IdToken ?? tokens.IdToken };
                await store.SaveRefreshedAsync(sessionId, protector.Protect(next), result.ExpiresIn, CancellationToken.None).ConfigureAwait(false);
                _blockedUntil.TryRemove(sessionId, out _);
                return true;
            case TokenOutcome.SessionEnded:
                await RevokeAsync(sessionId).ConfigureAwait(false);
                LogEnded(logger, sessionId);
                return false;
            default:
                await BlockAsync(sessionId).ConfigureAwait(false);
                throw Unavailable(null);
        }
    }

    private enum TokenOutcome { Refreshed, SessionEnded, Failed }

    private sealed record TokenResult(TokenOutcome Outcome, string? RefreshToken = null, string? IdToken = null, int ExpiresIn = 0);

    private async Task<TokenResult> RedeemAsync(string refreshToken, CancellationToken cancellationToken)
    {
        var options = handlerOptions.Get(IdentityServer.Scheme);
        var configuration = await options.ConfigurationManager!.GetConfigurationAsync(cancellationToken).ConfigureAwait(false);
        using var content = new FormUrlEncodedContent(new Dictionary<string, string>
        {
            ["grant_type"] = "refresh_token",
            ["refresh_token"] = refreshToken,
            ["client_id"] = oidc.ClientId,
            ["client_secret"] = oidc.ClientSecret,
        });
        using var response = await http.CreateClient(HttpClientName).PostAsync(configuration.TokenEndpoint, content, cancellationToken).ConfigureAwait(false);
        using var body = await JsonDocument.ParseAsync(await response.Content.ReadAsStreamAsync(cancellationToken).ConfigureAwait(false), cancellationToken: cancellationToken)
            .ConfigureAwait(false);
        var root = body.RootElement;
        if (response.IsSuccessStatusCode)
        {
            return new TokenResult(
                TokenOutcome.Refreshed,
                root.TryGetProperty("refresh_token", out var rt) ? rt.GetString() : null,
                root.TryGetProperty("id_token", out var it) ? it.GetString() : null,
                root.TryGetProperty("expires_in", out var expires) && expires.TryGetInt32(out var seconds) ? seconds : 60);
        }
        return response.StatusCode == HttpStatusCode.BadRequest && root.TryGetProperty("error", out var error) && error.GetString() == "invalid_grant"
            ? new TokenResult(TokenOutcome.SessionEnded)
            : new TokenResult(TokenOutcome.Failed);
    }

    /// <summary>Fails closed: the revocation is not cancelled with the request that discovered it.</summary>
    private async Task RevokeAsync(Guid sessionId)
    {
        await using var scope = scopes.CreateAsyncScope();
        scope.ServiceProvider.GetRequiredService<Vietstar.Application.RequestContext>().Set(IdentityServices.BffContext());
        await scope.ServiceProvider.GetRequiredService<ISender>().Send(new EndRefusedSession(sessionId), CancellationToken.None).ConfigureAwait(false);
    }

    private async Task BlockAsync(Guid sessionId)
    {
        _blockedUntil[sessionId] = DateTimeOffset.UtcNow + oidc.RefreshInterval;
        await store.BlockAsync(sessionId, oidc.RefreshInterval).ConfigureAwait(false);
    }

    private static VietstarException Unavailable(Exception? inner) =>
        inner is null
            ? new VietstarException(ErrorCode.Infrastructure, "identity provider unavailable")
            : new VietstarException(ErrorCode.Infrastructure, "identity provider unavailable", inner);

    [LoggerMessage(Level = LogLevel.Warning, Message = "session refresh failed: identity provider unreachable ({Error})")]
    private static partial void LogUnreachable(ILogger logger, string error);

    [LoggerMessage(Level = LogLevel.Information, Message = "session {SessionId} ended by the identity provider")]
    private static partial void LogEnded(ILogger logger, Guid sessionId);
}
