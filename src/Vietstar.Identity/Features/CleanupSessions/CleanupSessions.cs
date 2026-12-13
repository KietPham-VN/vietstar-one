using Vietstar.Application;
using Vietstar.Database;
using Vietstar.Identity.Domain;
using Vietstar.Identity.Features.CompleteOidcLogin;
using Vietstar.Identity.Views;
using Vietstar.SharedKernel;

namespace Vietstar.Identity.Features.CleanupSessions;

public sealed record CleanupReport(long Sessions, long Tokens, long Throttles, long LogoutTokens, long LegacySessionsRevoked);

/// <summary>
/// Housekeeping (legacy <c>cleanup</c>): deletes sessions and links that ended more than a week ago, idle throttle
/// rows and expired logout-token records, at most <see cref="Batch"/> rows of each kind. With
/// <see cref="RevokeLegacySessions"/> it also revokes live sessions that are not bound to an identity-provider login
/// (sessions created by the legacy password sign-in), which is the intended cutover step.
/// </summary>
public sealed record CleanupSessions(int Batch = 1000, bool RevokeLegacySessions = false) : IAppCommand<CleanupReport>
{
    static string IAppCommand<CleanupReport>.Name => "identity.sessions.cleanup";
}

internal sealed class CleanupSessionsAuthorizer : IRequestAuthorizer<CleanupSessions>
{
    public ValueTask AuthorizeAsync(CleanupSessions request, OperationContext context, CancellationToken cancellationToken)
    {
        IdentityServices.RequireMaintenance(context);
        return ValueTask.CompletedTask;
    }
}

internal sealed class CleanupSessionsHandler(DatabaseSession session) : Mediator.ICommandHandler<CleanupSessions, CleanupReport>
{
    public async ValueTask<CleanupReport> Handle(CleanupSessions command, CancellationToken cancellationToken)
    {
        var batch = Math.Clamp(command.Batch, 1, 10_000);
        long legacy = 0;
        if (command.RevokeLegacySessions)
        {
            legacy = await ExecuteAsync("""
                UPDATE identity_sessions s SET revoked_at = clock_timestamp(), revoked_reason = $1
                WHERE s.revoked_at IS NULL AND NOT EXISTS (SELECT 1 FROM identity_oidc_sessions o WHERE o.session_id = s.id)
                """, RevocationReason.SessionReplaced.Code(), cancellationToken).ConfigureAwait(false);
        }
        var sessions = await ExecuteAsync("""
            DELETE FROM identity_sessions WHERE id IN (
                SELECT id FROM identity_sessions
                WHERE COALESCE(revoked_at, LEAST(idle_expires_at, absolute_expires_at)) < clock_timestamp() - INTERVAL '7 days'
                LIMIT $1)
            """, batch, cancellationToken).ConfigureAwait(false);
        var tokens = await ExecuteAsync("""
            DELETE FROM identity_password_tokens WHERE id IN (
                SELECT id FROM identity_password_tokens WHERE COALESCE(consumed_at, expires_at) < clock_timestamp() - INTERVAL '7 days' LIMIT $1)
            """, batch, cancellationToken).ConfigureAwait(false);
        var throttles = await ExecuteAsync("""
            DELETE FROM identity_auth_throttle WHERE (bucket, key_hash) IN (
                SELECT bucket, key_hash FROM identity_auth_throttle
                WHERE updated_at < clock_timestamp() - INTERVAL '1 day' AND (blocked_until IS NULL OR blocked_until < clock_timestamp())
                LIMIT $1)
            """, batch, cancellationToken).ConfigureAwait(false);
        var logoutTokens = await ExecuteAsync("""
            DELETE FROM identity_logout_tokens WHERE (issuer, token_id) IN (
                SELECT issuer, token_id FROM identity_logout_tokens WHERE expires_at < clock_timestamp() LIMIT $1)
            """, batch, cancellationToken).ConfigureAwait(false);
        return new CleanupReport(sessions, tokens, throttles, logoutTokens, legacy);
    }

    private async Task<long> ExecuteAsync<T>(string sql, T parameter, CancellationToken cancellationToken) where T : notnull
    {
        await using var command = session.Sql(sql).With(parameter);
        return await command.ExecuteNonQueryAsync(cancellationToken).ConfigureAwait(false);
    }
}
