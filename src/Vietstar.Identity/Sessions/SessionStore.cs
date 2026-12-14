using System.Text.Json.Nodes;
using NpgsqlTypes;
using Vietstar.Application;
using Vietstar.Database;
using Vietstar.Identity.Domain;
using Vietstar.Identity.Views;
using Vietstar.SharedKernel;

namespace Vietstar.Identity.Sessions;

/// <summary>A freshly created session; the token is shown to the client once and only its digest is stored.</summary>
public sealed record NewSession(SessionId Id, SecretToken Token, DateTimeOffset IdleExpiresAt, DateTimeOffset AbsoluteExpiresAt);

/// <summary>Session rows changed inside the pipeline transaction (legacy <c>session.rs</c>).</summary>
internal static class SessionStore
{
    public static async Task<NewSession> CreateAsync(
        DatabaseSession session, SessionOptions options, Guid user, SessionKind kind, ClientInfo client, CancellationToken cancellationToken)
    {
        var id = SessionId.Generate();
        var token = SecretToken.Generate();
        var agent = new string(client.UserAgent.EnumerateRunes().Take(256).SelectMany(static r => r.ToString()).ToArray());
        await using var command = session.Sql("""
            INSERT INTO identity_sessions (
                id, user_id, token_hash, kind, created_at, last_seen_at, idle_expires_at, absolute_expires_at, user_agent, client_ip
            ) VALUES (
                $1, $2, $3, $4, clock_timestamp(), clock_timestamp(),
                clock_timestamp() + $5 * INTERVAL '1 millisecond', clock_timestamp() + $6 * INTERVAL '1 millisecond', $7, $8
            ) RETURNING idle_expires_at, absolute_expires_at
            """)
            .With(id.Value).With(user).With(token.Digest()).With(Code(kind))
            .With((long)options.IdleTimeout.TotalMilliseconds).With((long)options.AbsoluteTimeout.TotalMilliseconds)
            .With(agent).With(client.Address, NpgsqlDbType.Inet);
        await using var reader = await command.ExecuteReaderAsync(cancellationToken).ConfigureAwait(false);
        await reader.ReadAsync(cancellationToken).ConfigureAwait(false);
        return new NewSession(id, token, reader.GetFieldValue<DateTimeOffset>(0), reader.GetFieldValue<DateTimeOffset>(1));
    }

    /// <summary>Revokes one live session of the user; returns the identity-provider session it was bound to, if any.</summary>
    public static async Task<(bool Revoked, string? Issuer, string? IdpSession)> RevokeOneAsync(
        DatabaseSession session, Guid sessionId, Guid user, RevocationReason reason, CancellationToken cancellationToken)
    {
        await using var command = session.Sql("""
            WITH revoked AS (
                UPDATE identity_sessions SET revoked_at = clock_timestamp(), revoked_reason = $3
                WHERE id = $1 AND user_id = $2 AND revoked_at IS NULL
                RETURNING id
            )
            SELECT o.issuer, o.idp_session_id FROM revoked LEFT JOIN identity_oidc_sessions o ON o.session_id = revoked.id
            """).With(sessionId).With(user).With(reason.Code());
        await using var reader = await command.ExecuteReaderAsync(cancellationToken).ConfigureAwait(false);
        return await reader.ReadAsync(cancellationToken).ConfigureAwait(false)
            ? (true, reader.IsDBNull(0) ? null : reader.GetString(0), reader.IsDBNull(1) ? null : reader.GetString(1))
            : (false, null, null);
    }

    /// <summary>Revokes every live session of the user, optionally keeping one.</summary>
    public static async Task<long> RevokeAllAsync(
        DatabaseSession session, Guid user, Guid? except, RevocationReason reason, CancellationToken cancellationToken)
    {
        await using var command = session.Sql("""
            UPDATE identity_sessions SET revoked_at = clock_timestamp(), revoked_reason = $3
            WHERE user_id = $1 AND revoked_at IS NULL AND ($2::uuid IS NULL OR id <> $2)
            """).With(user).With(except, NpgsqlDbType.Uuid).With(reason.Code());
        return await command.ExecuteNonQueryAsync(cancellationToken).ConfigureAwait(false);
    }

    public static async Task<List<SessionView>> ListLiveAsync(DatabaseSession session, Guid user, CancellationToken cancellationToken)
    {
        await using var command = session.Sql("""
            SELECT id, kind, created_at, last_seen_at, idle_expires_at, absolute_expires_at, user_agent
            FROM identity_sessions
            WHERE user_id = $1 AND revoked_at IS NULL
              AND idle_expires_at > clock_timestamp() AND absolute_expires_at > clock_timestamp()
            ORDER BY created_at DESC, id DESC
            LIMIT 100
            """).With(user);
        var sessions = new List<SessionView>();
        await using var reader = await command.ExecuteReaderAsync(cancellationToken).ConfigureAwait(false);
        while (await reader.ReadAsync(cancellationToken).ConfigureAwait(false))
        {
            sessions.Add(new SessionView(
                reader.GetGuid(0), reader.GetString(1), reader.GetFieldValue<DateTimeOffset>(2), reader.GetFieldValue<DateTimeOffset>(3),
                reader.GetFieldValue<DateTimeOffset>(4), reader.GetFieldValue<DateTimeOffset>(5), reader.GetString(6)));
        }
        return sessions;
    }

    public static string Code(SessionKind kind) => kind == SessionKind.Browser ? "browser" : "native";
}

/// <summary>
/// Events that make the identity provider follow local account changes (see <c>Keycloak/</c>). Every event of
/// one user is an <c>identity.user</c> aggregate event at the user's current version, so the outbox delivers
/// them in order. The payload carries identifiers only; consumers read the current state.
/// </summary>
internal static class IdentityEvents
{
    public const string AggregateType = "identity.user";
    public const string UserCreated = "identity.user.created";
    public const string UserUpdated = "identity.user.updated";
    public const string UserDisabled = "identity.user.disabled";
    public const string UserEnabled = "identity.user.enabled";

    /// <summary>All of the user's sessions ended locally: end them at the identity provider too.</summary>
    public const string SessionsRevoked = "identity.user.sessions_revoked";

    /// <summary>One session bound to an identity-provider session ended locally.</summary>
    public const string SessionEnded = "identity.session.ended";

    public static readonly string[] All = [UserCreated, UserUpdated, UserDisabled, UserEnabled, SessionsRevoked, SessionEnded];

    public static void Record(
        DatabaseSession session, IRequestContext requestContext, IClock clock, string eventType, Guid user, long version, JsonObject? extra = null)
    {
        var payload = new JsonObject { ["user_id"] = user.ToString(), ["version"] = version };
        foreach (var (key, value) in extra ?? [])
        {
            payload[key] = value?.DeepClone();
        }
        session.Events.Record(
            EventMetadata.Create(new AggregateRef(AggregateId.From(user), AggregateType, AggregateVersion.From(version)), eventType, 1, requestContext.Current, clock),
            payload);
    }

    /// <summary>Records the event at the user's current version (for changes that do not bump it).</summary>
    public static async Task RecordAtCurrentVersionAsync(
        DatabaseSession session, IRequestContext requestContext, IClock clock, string eventType, Guid user, JsonObject? extra, CancellationToken cancellationToken)
    {
        await using var command = session.Sql("SELECT version FROM identity_users WHERE id = $1").With(user);
        if (await command.ExecuteScalarAsync(cancellationToken).ConfigureAwait(false) is long version)
        {
            Record(session, requestContext, clock, eventType, user, version, extra);
        }
    }
}
