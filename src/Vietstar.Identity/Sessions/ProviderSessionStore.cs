using Npgsql;
using Vietstar.SharedKernel;

namespace Vietstar.Identity.Sessions;

public enum ProviderSessionState
{
    Fresh,
    Ended,
    Claimed,
}

/// <summary>
/// The refresh bookkeeping of browser sessions bound to a Keycloak login (<c>identity_oidc_sessions</c>): a refresh is
/// claimed in PostgreSQL so that only one instance redeems a refresh token at a time. Revocation is a command
/// (<see cref="Features.EndRefusedSession.EndRefusedSession"/>), so that it is audited.
/// </summary>
public sealed class ProviderSessionStore(NpgsqlDataSource dataSource)
{
    /// <summary>Claims an expired binding for <paramref name="hold"/>; returns its protected tokens, or null when not claimable.</summary>
    public async Task<string?> ClaimAsync(Guid sessionId, TimeSpan hold, CancellationToken cancellationToken)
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
        command.Parameters.AddWithValue((long)hold.TotalMilliseconds);
        return await Database(() => command.ExecuteScalarAsync(cancellationToken)).ConfigureAwait(false) as string;
    }

    public async Task<ProviderSessionState> StateAsync(Guid sessionId, CancellationToken cancellationToken)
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
            return ProviderSessionState.Ended;
        }
        return reader.GetBoolean(1) ? ProviderSessionState.Fresh : ProviderSessionState.Claimed;
    }

    /// <summary>Stores the refreshed binding and releases the claim.</summary>
    public async Task SaveRefreshedAsync(Guid sessionId, string protectedTokens, int expiresInSeconds, CancellationToken cancellationToken)
    {
        await using var command = dataSource.CreateCommand("""
            UPDATE identity_oidc_sessions
            SET protected_tokens = $2, access_expires_at = clock_timestamp() + $3 * INTERVAL '1 second',
                refreshed_at = clock_timestamp(), refresh_claimed_until = NULL
            WHERE session_id = $1
            """);
        command.Parameters.AddWithValue(sessionId);
        command.Parameters.AddWithValue(protectedTokens);
        command.Parameters.AddWithValue((long)Math.Max(1, expiresInSeconds));
        await Database(() => command.ExecuteNonQueryAsync(cancellationToken)).ConfigureAwait(false);
    }

    /// <summary>Blocks further refresh attempts of the session, on every instance, for <paramref name="interval"/>.</summary>
    public async Task BlockAsync(Guid sessionId, TimeSpan interval)
    {
        await using var command = dataSource.CreateCommand(
            "UPDATE identity_oidc_sessions SET refresh_claimed_until = clock_timestamp() + $2 * INTERVAL '1 millisecond' WHERE session_id = $1");
        command.Parameters.AddWithValue(sessionId);
        command.Parameters.AddWithValue((long)interval.TotalMilliseconds);
        await Database(() => command.ExecuteNonQueryAsync(CancellationToken.None)).ConfigureAwait(false);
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
}
