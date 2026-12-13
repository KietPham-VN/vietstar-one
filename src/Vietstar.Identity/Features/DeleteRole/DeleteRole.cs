using Mediator;
using Vietstar.Application;
using Vietstar.Database;
using Vietstar.Database.Pipeline;
using Vietstar.Identity.Access;
using Vietstar.Identity.Domain;
using Vietstar.Identity.Features.UpdateRole;
using Vietstar.Identity.Views;
using Vietstar.SharedKernel;

namespace Vietstar.Identity.Features.DeleteRole;

/// <summary>Soft-deletes an unassigned custom role.</summary>
public sealed record DeleteRole(Guid RoleId, long ExpectedVersion) : IAppCommand<Unit>
{
    static string IAppCommand<Unit>.Name => "identity.role.delete";
}

internal sealed class DeleteRoleAuthorizer(IdentityAccess access) : IRequestAuthorizer<DeleteRole>
{
    public async ValueTask AuthorizeAsync(DeleteRole request, OperationContext context, CancellationToken cancellationToken)
    {
        var (_, grants) = await access.ActorAsync(context, cancellationToken).ConfigureAwait(false);
        IdentityAccess.Require(grants, Permissions.RolesDelete, AccessScope.Global);
    }
}

internal sealed class DeleteRoleHandler(DatabaseSession session, AuditLog audit) : ICommandHandler<DeleteRole, Unit>
{
    public async ValueTask<Unit> Handle(DeleteRole command, CancellationToken cancellationToken)
    {
        await RoleLock.LockForChangeAsync(session, command.RoleId, command.ExpectedVersion, cancellationToken).ConfigureAwait(false);
        await using (var assigned = session.Sql(
            "SELECT EXISTS (SELECT 1 FROM identity_role_assignments WHERE role_id = $1 AND revoked_at IS NULL)").With(command.RoleId))
        {
            if ((bool)(await assigned.ExecuteScalarAsync(cancellationToken).ConfigureAwait(false))!)
            {
                throw new VietstarException(ErrorCode.FailedPrecondition);
            }
        }
        await using (var delete = session.Sql("""
            UPDATE identity_roles SET deleted_at = clock_timestamp(), version = version + 1, updated_at = clock_timestamp()
            WHERE id = $1
            """).With(command.RoleId))
        {
            await delete.ExecuteNonQueryAsync(cancellationToken).ConfigureAwait(false);
        }
        await audit.AppendAsync("identity.role.deleted", "identity.role", command.RoleId, cancellationToken).ConfigureAwait(false);
        return Unit.Value;
    }
}
