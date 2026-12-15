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

namespace Vietstar.Identity.Features.RemoveRoleAssignment;

/// <summary>Ends a role assignment; never removes the last active permanent global administrator.</summary>
public sealed record RemoveRoleAssignment(Guid AssignmentId) : IAppCommand<Unit>
{
    static string IAppCommand<Unit>.Name => "identity.role.unassign";
}

internal sealed class RemoveRoleAssignmentAuthorizer(IdentityAccess access) : IRequestAuthorizer<RemoveRoleAssignment>
{
    public async ValueTask AuthorizeAsync(RemoveRoleAssignment request, OperationContext context, CancellationToken cancellationToken)
    {
        await access.LockAdministratorRoleAsync(cancellationToken).ConfigureAwait(false);
        var (principal, grants) = await access.ActorAsync(context, cancellationToken).ConfigureAwait(false);
        IdentityAccess.RequireAnyScope(grants, Permissions.RolesAssign);
        var assignment = await IdentityViews.LoadAssignmentAsync(access.Session, request.AssignmentId, cancellationToken).ConfigureAwait(false)
            ?? throw new VietstarException(ErrorCode.NotFound);
        IdentityAccess.Require(grants, Permissions.RolesAssign, assignment.Scope);
        var role = await IdentityViews.LoadRoleAsync(access.Session, assignment.RoleId, cancellationToken).ConfigureAwait(false)
            ?? throw new VietstarException(ErrorCode.NotFound);
        await access.RequireMayRemoveAsync(
            principal, grants, assignment.UserId, IdentityViews.CodesOf(role), assignment.Scope, assignment.ExpiresAt, cancellationToken).ConfigureAwait(false);
    }
}

internal sealed class RemoveRoleAssignmentHandler(DatabaseSession session, IdentityAccess access, AuditLog audit, IRequestContext requestContext)
    : ICommandHandler<RemoveRoleAssignment, Unit>
{
    public async ValueTask<Unit> Handle(RemoveRoleAssignment command, CancellationToken cancellationToken)
    {
        var actor = requestContext.Current.Actor.AuditActorId;
        var removed = await session.Db<IdentityDbContext>().Set<RoleAssignmentRow>()
            .Where(a => a.Id == command.AssignmentId && a.RevokedAt == null)
            .ExecuteUpdateAsync(set => set
                .SetProperty(a => a.RevokedAt, _ => (DateTimeOffset?)PostgresFunctions.ClockTimestamp())
                .SetProperty(a => a.RevokedBy, actor), cancellationToken)
            .ConfigureAwait(false);
        if (removed != 1)
        {
            throw new VietstarException(ErrorCode.NotFound);
        }
        var administrator = await access.LockAdministratorRoleAsync(cancellationToken).ConfigureAwait(false);
        await access.EnsureAdministratorRemainsAsync(administrator, cancellationToken).ConfigureAwait(false);
        await audit.AppendAsync("identity.role.unassigned", "identity.role_assignment", command.AssignmentId, cancellationToken).ConfigureAwait(false);
        return Unit.Value;
    }
}
