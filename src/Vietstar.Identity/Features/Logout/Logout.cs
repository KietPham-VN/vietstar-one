using System.Text.Json.Nodes;
using Vietstar.Application;
using Vietstar.Database;
using Vietstar.Database.Pipeline;
using Vietstar.Identity.Access;
using Vietstar.Identity.Domain;
using Vietstar.Identity.Sessions;
using Vietstar.SharedKernel;

namespace Vietstar.Identity.Features.Logout;

/// <summary>
/// Ends the caller's session (<see cref="All"/> = false) or all of the caller's sessions, here at once and at the
/// identity provider through the outbox. Returns the number of sessions revoked.
/// </summary>
public sealed record Logout(bool All) : IAppCommand<long>
{
    static string IAppCommand<long>.Name => "identity.logout";
}

internal sealed class LogoutAuthorizer(IdentityAccess access) : IRequestAuthorizer<Logout>
{
    public async ValueTask AuthorizeAsync(Logout request, OperationContext context, CancellationToken cancellationToken) =>
        await access.RequireSelfAsync(context, GrantLock.Shared, cancellationToken).ConfigureAwait(false);
}

internal sealed class LogoutHandler(DatabaseSession session, AuditLog audit, IRequestContext requestContext, IClock clock)
    : Mediator.ICommandHandler<Logout, long>
{
    public async ValueTask<long> Handle(Logout command, CancellationToken cancellationToken)
    {
        var principal = Principal.FromContext(requestContext.Current);
        long revoked;
        if (command.All)
        {
            revoked = await SessionStore.RevokeAllAsync(session, principal.UserId, null, RevocationReason.LogoutAll, cancellationToken).ConfigureAwait(false);
            await audit.AppendAsync("identity.sessions.logged_out_all", "identity.user", principal.UserId, cancellationToken).ConfigureAwait(false);
            await IdentityEvents.RecordAtCurrentVersionAsync(session, requestContext, clock, IdentityEvents.SessionsRevoked, principal.UserId, null, cancellationToken)
                .ConfigureAwait(false);
        }
        else
        {
            var (ended, issuer, idpSession) = await SessionStore.RevokeOneAsync(
                session, principal.SessionId, principal.UserId, RevocationReason.Logout, cancellationToken).ConfigureAwait(false);
            revoked = ended ? 1 : 0;
            await audit.AppendAsync("identity.session.logged_out", "identity.session", principal.SessionId, cancellationToken).ConfigureAwait(false);
            await SessionEvents.EndAtProviderAsync(session, requestContext, clock, principal.UserId, issuer, idpSession, cancellationToken).ConfigureAwait(false);
        }
        return revoked;
    }
}

internal static class SessionEvents
{
    /// <summary>Asks the identity provider to end the SSO session a revoked application session was bound to.</summary>
    public static async Task EndAtProviderAsync(
        DatabaseSession session, IRequestContext requestContext, IClock clock, Guid user, string? issuer, string? idpSession, CancellationToken cancellationToken)
    {
        if (issuer is null || idpSession is null)
        {
            return;
        }
        await IdentityEvents.RecordAtCurrentVersionAsync(
            session, requestContext, clock, IdentityEvents.SessionEnded, user,
            new JsonObject { ["issuer"] = issuer, ["idp_session_id"] = idpSession }, cancellationToken).ConfigureAwait(false);
    }
}
