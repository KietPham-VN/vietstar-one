using Mediator;
using Vietstar.Application;
using Vietstar.Database;
using Vietstar.Database.Pipeline;
using Vietstar.Identity.Access;
using Vietstar.Identity.Domain;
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
        await using (var revoke = session.Sql("""
            UPDATE identity_permission_grants SET revoked_at = clock_timestamp(), revoked_by = $2
            WHERE id = $1 AND revoked_at IS NULL
            """).With(command.GrantId).With(requestContext.Current.Actor.AuditActorId, NpgsqlTypes.NpgsqlDbType.Uuid))
        {
            if (await revoke.ExecuteNonQueryAsync(cancellationToken).ConfigureAwait(false) != 1)
            {
                throw new VietstarException(ErrorCode.NotFound);
            }
        }
        await audit.AppendAsync("identity.permission.revoked", "identity.permission_grant", command.GrantId, cancellationToken).ConfigureAwait(false);
        return Unit.Value;
    }
}
