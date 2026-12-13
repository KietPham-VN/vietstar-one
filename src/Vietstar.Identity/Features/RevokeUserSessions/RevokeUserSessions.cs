using Vietstar.Application;
using Vietstar.Database;
using Vietstar.Database.Pipeline;
using Vietstar.Identity.Access;
using Vietstar.Identity.Domain;
using Vietstar.Identity.Sessions;
using Vietstar.SharedKernel;

namespace Vietstar.Identity.Features.RevokeUserSessions;

/// <summary>An administrator ends every session of another user (reason <c>revoked_by_admin</c>), here and at the identity provider.</summary>
public sealed record RevokeUserSessions(Guid UserId) : IAppCommand<long>
{
    static string IAppCommand<long>.Name => "identity.sessions.revoke_user";
}

internal sealed class RevokeUserSessionsAuthorizer(IdentityAccess access) : IRequestAuthorizer<RevokeUserSessions>
{
    public async ValueTask AuthorizeAsync(RevokeUserSessions request, OperationContext context, CancellationToken cancellationToken)
    {
        var (principal, grants) = await access.ActorAsync(context, cancellationToken).ConfigureAwait(false);
        IdentityAccess.Require(grants, Permissions.SessionsRevoke, AccessScope.Global);
        await access.RequireDominatesAsync(principal, grants, request.UserId, cancellationToken).ConfigureAwait(false);
    }
}

internal sealed class RevokeUserSessionsHandler(DatabaseSession session, AuditLog audit, IRequestContext requestContext, IClock clock)
    : Mediator.ICommandHandler<RevokeUserSessions, long>
{
    public async ValueTask<long> Handle(RevokeUserSessions command, CancellationToken cancellationToken)
    {
        var revoked = await SessionStore.RevokeAllAsync(session, command.UserId, null, RevocationReason.RevokedByAdmin, cancellationToken).ConfigureAwait(false);
        await audit.AppendAsync("identity.sessions.revoked", "identity.user", command.UserId, cancellationToken).ConfigureAwait(false);
        await IdentityEvents.RecordAtCurrentVersionAsync(session, requestContext, clock, IdentityEvents.SessionsRevoked, command.UserId, null, cancellationToken)
            .ConfigureAwait(false);
        return revoked;
    }
}
