using Vietstar.Application;
using Vietstar.Database;
using Vietstar.Identity.Features.CompleteOidcLogin;
using Vietstar.Identity.Views;
using Vietstar.SharedKernel;

namespace Vietstar.Identity.Features.CleanupSessions;

public sealed record CleanupReport(long Sessions, long LogoutTokens);

/// <summary>
/// Housekeeping (legacy <c>cleanup</c>): deletes sessions that ended more than a week ago (with their provider links)
/// and expired logout-token records, at most <see cref="Batch"/> rows of each kind. It only removes records that no
/// longer have any effect, so it writes no audit record.
/// </summary>
public sealed record CleanupSessions(int Batch = 1000) : IAppCommand<CleanupReport>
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
        var sessions = await ExecuteAsync("""
            DELETE FROM identity_sessions WHERE id IN (
                SELECT id FROM identity_sessions
                WHERE COALESCE(revoked_at, LEAST(idle_expires_at, absolute_expires_at)) < clock_timestamp() - INTERVAL '7 days'
                LIMIT $1)
            """, batch, cancellationToken).ConfigureAwait(false);
        var logoutTokens = await ExecuteAsync("""
            DELETE FROM identity_logout_tokens WHERE (issuer, token_id) IN (
                SELECT issuer, token_id FROM identity_logout_tokens WHERE expires_at < clock_timestamp() LIMIT $1)
            """, batch, cancellationToken).ConfigureAwait(false);
        return new CleanupReport(sessions, logoutTokens);
    }

    private async Task<long> ExecuteAsync(string sql, int batch, CancellationToken cancellationToken)
    {
        await using var command = session.Sql(sql).With(batch);
        return await command.ExecuteNonQueryAsync(cancellationToken).ConfigureAwait(false);
    }
}
