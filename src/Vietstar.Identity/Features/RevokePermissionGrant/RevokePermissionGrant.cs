using Mediator;
using Microsoft.EntityFrameworkCore;
using Vietstar.Application;
using Vietstar.Database;
using Vietstar.Database.Persistence;
using Vietstar.Database.Pipeline;
using Vietstar.Identity.Access;
using Vietstar.Identity.Domain;
using Vietstar.Identity.Persistence;
using Vietstar.Identity.Views;
using Vietstar.SharedKernel;

namespace Vietstar.Identity.Features.RevokePermissionGrant;

/// <summary>Ends a direct permission grant.</summary>
public sealed record RevokePermissionGrant(Guid GrantId) : IAppCommand<Unit>
{
    static string IAppCommand<Unit>.Name => "identity.permission.revoke";
}

internal sealed class RevokePermissionGrantAuthorizer(IdentityAccess access) : IRequestAuthorizer<RevokePermissionGrant>
{
    public async ValueTask AuthorizeAsync(RevokePermissionGrant request, OperationContext context, CancellationToken cancellationToken)
    {
        var (principal, grants) = await access.ActorAsync(context, cancellationToken).ConfigureAwait(false);
        IdentityAccess.RequireAnyScope(grants, Permissions.PermissionsRevoke);
        var grant = await IdentityViews.LoadGrantAsync(access.Session, request.GrantId, cancellationToken).ConfigureAwait(false)
            ?? throw new VietstarException(ErrorCode.NotFound);
        IdentityAccess.Require(grants, Permissions.PermissionsRevoke, grant.Scope);
        IReadOnlyList<PermissionEntry> permissions = Permissions.Parse(grant.Code) is { } permission ? [permission] : [];
        await access.RequireMayRemoveAsync(principal, grants, grant.UserId, permissions, grant.Scope, grant.ExpiresAt, cancellationToken)
            .ConfigureAwait(false);
    }
}

internal sealed class RevokePermissionGrantHandler(DatabaseSession session, AuditLog audit, IRequestContext requestContext)
    : ICommandHandler<RevokePermissionGrant, Unit>
{
    public async ValueTask<Unit> Handle(RevokePermissionGrant command, CancellationToken cancellationToken)
    {
        var actor = requestContext.Current.Actor.AuditActorId;
        var revoked = await session.Db<IdentityDbContext>().Set<PermissionGrantRow>()
            .Where(g => g.Id == command.GrantId && g.RevokedAt == null)
            .ExecuteUpdateAsync(set => set
                .SetProperty(g => g.RevokedAt, _ => (DateTimeOffset?)PostgresFunctions.ClockTimestamp())
                .SetProperty(g => g.RevokedBy, actor), cancellationToken)
            .ConfigureAwait(false);
        if (revoked != 1)
        {
            throw new VietstarException(ErrorCode.NotFound);
        }
        await audit.AppendAsync("identity.permission.revoked", "identity.permission_grant", command.GrantId, cancellationToken).ConfigureAwait(false);
        return Unit.Value;
    }
}
