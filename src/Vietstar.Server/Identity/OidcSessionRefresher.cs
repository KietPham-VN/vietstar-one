using System.Collections.Concurrent;
using System.Net;
using System.Text.Json;
using Microsoft.AspNetCore.Authentication.OpenIdConnect;
using Microsoft.Extensions.Options;
using Npgsql;
using Vietstar.Identity.Domain;
using Vietstar.Identity.Sessions;
using Vietstar.SharedKernel;

namespace Vietstar.Server.Identity;

/// <summary>
/// Fail-closed revalidation of browser sessions bound to a Keycloak login. When the stored access-token lifetime has
/// passed, the refresh token is redeemed: success extends the binding, <c>invalid_grant</c> (user disabled, logged
/// out or session expired at Keycloak) revokes the session at once, and an unreachable Keycloak makes the request
/// fail with UNAVAILABLE. Attempts are serialized per session in-process and claimed in PostgreSQL across
/// instances; a failed attempt blocks further attempts of that session for <see cref="OidcOptions.RefreshInterval"/>.
/// </summary>
internal sealed partial class OidcSessionRefresher(
    NpgsqlDataSource dataSource, OidcOptions oidc, IOptionsMonitor<OpenIdConnectOptions> handlerOptions, IHttpClientFactory http,
    ProviderTokenProtector protector, ILogger<OidcSessionRefresher> logger) : IIdentityProviderSessions
{
    public const string HttpClientName = "vietstar-oidc";

    private readonly ConcurrentDictionary<Guid, SemaphoreSlim> _gates = new();
    private readonly ConcurrentDictionary<Guid, DateTimeOffset> _blockedUntil = new();

    public async Task<bool> RevalidateAsync(Guid sessionId, CancellationToken cancellationToken)
    {
        if (_blockedUntil.TryGetValue(sessionId, out var blocked) && DateTimeOffset.UtcNow < blocked)
        {
            throw Unavailable(null);
        }
        var gate = _gates.GetOrAdd(sessionId, static _ => new SemaphoreSlim(1, 1));
        await gate.WaitAsync(cancellationToken).ConfigureAwait(false);
        try
        {
            var deadline = DateTimeOffset.UtcNow + oidc.RequestTimeout + TimeSpan.FromSeconds(1);
            while (true)
            {
                if (await ClaimAsync(sessionId, cancellationToken).ConfigureAwait(false) is { } protectedTokens)
                {
                    return await RefreshAsync(sessionId, protectedTokens, cancellationToken).ConfigureAwait(false);
                }
                switch (await StateAsync(sessionId, cancellationToken).ConfigureAwait(false))
                {
                    case SessionState.Fresh:
                        return true;
                    case SessionState.Ended:
                        return false;
                    case SessionState.Claimed when DateTimeOffset.UtcNow < deadline:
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

    private async Task<string?> ClaimAsync(Guid sessionId, CancellationToken cancellationToken)
    {
        await using var command = dataSource.CreateCommand("""
            UPDATE identity_oidc_sessions o SET refresh_claimed_until = clock_timestamp() + $2 * INTERVAL '1 millisecond'
            FROM identity_sessions s
            WHERE o.session_id = $1 AND s.id = o.session_id AND s.revoked_at IS NULL
              AND o.access_expires_at <= clock_timestamp()
              AND (o.refresh_claimed_until IS NULL OR o.refresh_claimed_until <= clock_timestamp())
            RETURNING o.protected_tokens
            """);
        command.Parameters.AddWithValue(sessionId);
        command.Parameters.AddWithValue((long)(oidc.RequestTimeout + TimeSpan.FromSeconds(2)).TotalMilliseconds);
        return await Database(() => command.ExecuteScalarAsync(cancellationToken)).ConfigureAwait(false) as string;
    }

    private enum SessionState { Fresh, Ended, Claimed }

    private async Task<SessionState> StateAsync(Guid sessionId, CancellationToken cancellationToken)
    {
        await using var command = dataSource.CreateCommand("""
            SELECT s.revoked_at IS NOT NULL, o.access_expires_at > clock_timestamp()
            FROM identity_sessions s JOIN identity_oidc_sessions o ON o.session_id = s.id
            WHERE s.id = $1
            """);
        command.Parameters.AddWithValue(sessionId);
        await using var reader = await Database(() => command.ExecuteReaderAsync(cancellationToken)).ConfigureAwait(false);
        if (!await reader.ReadAsync(cancellationToken).ConfigureAwait(false) || reader.GetBoolean(0))
        {
            return SessionState.Ended;
        }
        return reader.GetBoolean(1) ? SessionState.Fresh : SessionState.Claimed;
    }

    private async Task<bool> RefreshAsync(Guid sessionId, string protectedTokens, CancellationToken cancellationToken)
    {
        if (protector.Unprotect(protectedTokens) is not { RefreshToken: { Length: > 0 } refreshToken } tokens)
        {
            // The key ring no longer opens the binding: the session cannot be revalidated, so it ends.
            await RevokeAsync(sessionId, cancellationToken).ConfigureAwait(false);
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
            await BlockAsync(sessionId, cancellationToken).ConfigureAwait(false);
            LogUnreachable(logger, error.GetType().Name);
            throw Unavailable(error);
        }
        switch (result.Outcome)
        {
            case TokenOutcome.Refreshed:
                var next = tokens with { RefreshToken = result.RefreshToken ?? tokens.RefreshToken, IdToken = result.IdToken ?? tokens.IdToken };
                await using (var update = dataSource.CreateCommand("""
                    UPDATE identity_oidc_sessions
                    SET protected_tokens = $2, access_expires_at = clock_timestamp() + $3 * INTERVAL '1 second',
                        refreshed_at = clock_timestamp(), refresh_claimed_until = NULL
                    WHERE session_id = $1
                    """))
                {
                    update.Parameters.AddWithValue(sessionId);
                    update.Parameters.AddWithValue(protector.Protect(next));
                    update.Parameters.AddWithValue((long)Math.Max(1, result.ExpiresIn));
                    await Database(() => update.ExecuteNonQueryAsync(cancellationToken)).ConfigureAwait(false);
                }
                _blockedUntil.TryRemove(sessionId, out _);
                return true;
            case TokenOutcome.SessionEnded:
                await RevokeAsync(sessionId, cancellationToken).ConfigureAwait(false);
                LogEnded(logger, sessionId);
                return false;
            default:
                await BlockAsync(sessionId, cancellationToken).ConfigureAwait(false);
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

    private async Task RevokeAsync(Guid sessionId, CancellationToken cancellationToken)
    {
        await using var command = dataSource.CreateCommand(
            "UPDATE identity_sessions SET revoked_at = clock_timestamp(), revoked_reason = $2 WHERE id = $1 AND revoked_at IS NULL");
        command.Parameters.AddWithValue(sessionId);
        command.Parameters.AddWithValue(RevocationReason.IdpSessionEnded.Code());
        await Database(() => command.ExecuteNonQueryAsync(cancellationToken)).ConfigureAwait(false);
    }

    private async Task BlockAsync(Guid sessionId, CancellationToken cancellationToken)
    {
        _blockedUntil[sessionId] = DateTimeOffset.UtcNow + oidc.RefreshInterval;
        await using var command = dataSource.CreateCommand(
            "UPDATE identity_oidc_sessions SET refresh_claimed_until = clock_timestamp() + $2 * INTERVAL '1 millisecond' WHERE session_id = $1");
        command.Parameters.AddWithValue(sessionId);
        command.Parameters.AddWithValue((long)oidc.RefreshInterval.TotalMilliseconds);
        await Database(() => command.ExecuteNonQueryAsync(CancellationToken.None)).ConfigureAwait(false);
        _ = cancellationToken;
    }

    private static async Task<T> Database<T>(Func<Task<T>> action)
    {
        try
        {
            return await action().ConfigureAwait(false);
        }
        catch (NpgsqlException error)
        {
            throw new VietstarException(ErrorCode.Infrastructure, "session store unavailable", error);
        }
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
