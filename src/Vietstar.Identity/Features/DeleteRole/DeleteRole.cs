using Mediator;
using Microsoft.EntityFrameworkCore;
using Vietstar.Application;
using Vietstar.Database;
using Vietstar.Database.Persistence;
using Vietstar.Database.Pipeline;
using Vietstar.Identity.Access;
using Vietstar.Identity.Domain;
using Vietstar.Identity.Features.UpdateRole;
using Vietstar.Identity.Persistence;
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
        var db = session.Db<IdentityDbContext>();
        if (await db.Set<RoleAssignmentRow>().AnyAsync(a => a.RoleId == command.RoleId && a.RevokedAt == null, cancellationToken).ConfigureAwait(false))
        {
            throw new VietstarException(ErrorCode.FailedPrecondition);
        }
        await db.Set<RoleRow>()
            .Where(r => r.Id == command.RoleId)
            .ExecuteUpdateAsync(set => set
                .SetProperty(r => r.DeletedAt, _ => (DateTimeOffset?)PostgresFunctions.ClockTimestamp())
                .SetProperty(r => r.Version, r => r.Version + 1)
                .SetProperty(r => r.UpdatedAt, _ => PostgresFunctions.ClockTimestamp()), cancellationToken)
            .ConfigureAwait(false);
        await audit.AppendAsync("identity.role.deleted", "identity.role", command.RoleId, cancellationToken).ConfigureAwait(false);
        return Unit.Value;
    }
}
