using Mediator;
using Vietstar.Application;
using Vietstar.Database;
using Vietstar.Database.Pipeline;
using Vietstar.Identity.Access;
using Vietstar.Identity.Domain;
using Vietstar.Identity.Features.Logout;
using Vietstar.Identity.Sessions;
using Vietstar.SharedKernel;

namespace Vietstar.Identity.Features.RevokeOwnSession;

/// <summary>Ends one of the caller's own sessions (reason <c>revoked_by_user</c>).</summary>
public sealed record RevokeOwnSession(Guid SessionId) : IAppCommand<Unit>
{
    static string IAppCommand<Unit>.Name => "identity.session.revoke_own";
}

internal sealed class RevokeOwnSessionAuthorizer(IdentityAccess access) : IRequestAuthorizer<RevokeOwnSession>
{
    public async ValueTask AuthorizeAsync(RevokeOwnSession request, OperationContext context, CancellationToken cancellationToken) =>
        await access.RequireSelfAsync(context, GrantLock.Shared, cancellationToken).ConfigureAwait(false);
}

internal sealed class RevokeOwnSessionHandler(DatabaseSession session, AuditLog audit, IRequestContext requestContext, IClock clock)
    : ICommandHandler<RevokeOwnSession, Unit>
{
    public async ValueTask<Unit> Handle(RevokeOwnSession command, CancellationToken cancellationToken)
    {
        var principal = Principal.FromContext(requestContext.Current);
        var (revoked, issuer, idpSession) = await SessionStore.RevokeOneAsync(
            session, command.SessionId, principal.UserId, RevocationReason.RevokedByUser, cancellationToken).ConfigureAwait(false);
        if (!revoked)
        {
            throw new VietstarException(ErrorCode.NotFound);
        }
        await audit.AppendAsync("identity.session.revoked", "identity.session", command.SessionId, cancellationToken).ConfigureAwait(false);
        await SessionEvents.EndAtProviderAsync(session, requestContext, clock, principal.UserId, issuer, idpSession, cancellationToken).ConfigureAwait(false);
        return Unit.Value;
    }
}
