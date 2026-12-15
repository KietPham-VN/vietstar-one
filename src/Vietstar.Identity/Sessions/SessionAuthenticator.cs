using Npgsql;
using NpgsqlTypes;
using Vietstar.Identity.Views;
using Vietstar.SharedKernel;

namespace Vietstar.Identity.Sessions;

/// <summary>
/// The provider-side check of a browser session bound to an OIDC login. Called when the stored access-token
/// lifetime has passed; returns false when the provider ended the session (it is then revoked locally) and
/// throws <see cref="VietstarException"/> with <see cref="ErrorCode.Infrastructure"/> when the provider cannot
/// be reached, so the request fails closed.
/// </summary>
public interface IIdentityProviderSessions
{
    Task<bool> RevalidateAsync(Guid sessionId, CancellationToken cancellationToken);
}

/// <summary>
/// Resolves a presented session token (legacy <c>session::authenticate</c>): a live, unexpired session of this
/// kind whose user is active. The idle deadline, last-seen time and client details are written at most once
/// per touch interval. Runs on its own connection outside the request pipeline, so nothing it does depends on
/// or changes the request's operation context.
/// </summary>
internal sealed class SessionAuthenticator(NpgsqlDataSource dataSource, SessionOptions options, IIdentityProviderSessions? provider = null)
    : ISessionAuthenticator
{
    private const string Sql = """
        WITH live AS (
            SELECT s.id, s.user_id, s.last_seen_at, s.idle_expires_at, s.absolute_expires_at
            FROM identity_sessions s
            JOIN identity_users u ON u.id = s.user_id AND u.status = 'active'
            WHERE s.token_hash = $1 AND s.kind = $2 AND s.revoked_at IS NULL
              AND s.idle_expires_at > clock_timestamp()
              AND s.absolute_expires_at > clock_timestamp()
        ), touched AS (
            UPDATE identity_sessions s
            SET last_seen_at = clock_timestamp(),
                idle_expires_at = LEAST(clock_timestamp() + $3 * INTERVAL '1 millisecond', s.absolute_expires_at),
                user_agent = $5,
                client_ip = $6
            FROM live
            WHERE s.id = live.id AND live.last_seen_at < clock_timestamp() - $4 * INTERVAL '1 millisecond'
            RETURNING s.id, s.idle_expires_at
        )
        SELECT live.id, live.user_id, COALESCE(touched.idle_expires_at, live.idle_expires_at), live.absolute_expires_at,
               o.access_expires_at <= clock_timestamp() AS stale
        FROM live
        LEFT JOIN touched ON touched.id = live.id
        LEFT JOIN identity_oidc_sessions o ON o.session_id = live.id
        """;

    private const string SignOutSql = """
        SELECT s.id, s.user_id, s.idle_expires_at, s.absolute_expires_at
        FROM identity_sessions s
        JOIN identity_users u ON u.id = s.user_id AND u.status = 'active'
        WHERE s.token_hash = $1 AND s.kind = $2 AND s.revoked_at IS NULL
          AND s.idle_expires_at > clock_timestamp()
          AND s.absolute_expires_at > clock_timestamp()
        """;

    public async Task<AuthenticatedSession?> AuthenticateAsync(SecretToken token, SessionKind kind, ClientInfo client, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(token);
        ArgumentNullException.ThrowIfNull(client);
        AuthenticatedSession session;
        bool stale;
        try
        {
            await using var command = dataSource.CreateCommand(Sql);
            command.With(token.Digest()).With(SessionStore.Code(kind))
                .With((long)options.IdleTimeout.TotalMilliseconds).With((long)options.TouchInterval.TotalMilliseconds)
                .With(new string(client.UserAgent.EnumerateRunes().Take(256).SelectMany(static r => r.ToString()).ToArray()))
                .With(client.Address, NpgsqlDbType.Inet);
            await using var reader = await command.ExecuteReaderAsync(cancellationToken).ConfigureAwait(false);
            if (!await reader.ReadAsync(cancellationToken).ConfigureAwait(false))
            {
                return null;
            }
            session = new AuthenticatedSession(
                PrincipalId.From(reader.GetGuid(1)), SessionId.From(reader.GetGuid(0)),
                reader.GetFieldValue<DateTimeOffset>(2), reader.GetFieldValue<DateTimeOffset>(3));
            stale = !reader.IsDBNull(4) && reader.GetBoolean(4);
        }
        catch (NpgsqlException error)
        {
            throw new VietstarException(ErrorCode.Infrastructure, "session lookup failed", error);
        }
        if (stale)
        {
            if (provider is null)
            {
                // A provider-bound session without a configured provider cannot be revalidated: fail closed.
                throw new VietstarException(ErrorCode.Infrastructure, "identity provider not configured");
            }
            if (!await provider.RevalidateAsync(session.SessionId.Value, cancellationToken).ConfigureAwait(false))
            {
                return null;
            }
        }
        return session;
    }

    public async Task<AuthenticatedSession?> FindForSignOutAsync(SecretToken token, SessionKind kind, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(token);
        try
        {
            await using var command = dataSource.CreateCommand(SignOutSql);
            command.With(token.Digest()).With(SessionStore.Code(kind));
            await using var reader = await command.ExecuteReaderAsync(cancellationToken).ConfigureAwait(false);
            if (!await reader.ReadAsync(cancellationToken).ConfigureAwait(false))
            {
                return null;
            }
            return new AuthenticatedSession(
                PrincipalId.From(reader.GetGuid(1)), SessionId.From(reader.GetGuid(0)),
                reader.GetFieldValue<DateTimeOffset>(2), reader.GetFieldValue<DateTimeOffset>(3));
        }
        catch (NpgsqlException error)
        {
            throw new VietstarException(ErrorCode.Infrastructure, "session lookup failed", error);
        }
    }
}
