using Mediator;
using Vietstar.Application;
using Vietstar.Database;
using Vietstar.Database.Pipeline;
using Vietstar.Identity.Access;
using Vietstar.Identity.Domain;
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
        await using (var remove = session.Sql("""
            UPDATE identity_role_assignments SET revoked_at = clock_timestamp(), revoked_by = $2
            WHERE id = $1 AND revoked_at IS NULL
            """).With(command.AssignmentId).With(requestContext.Current.Actor.AuditActorId, NpgsqlTypes.NpgsqlDbType.Uuid))
        {
            if (await remove.ExecuteNonQueryAsync(cancellationToken).ConfigureAwait(false) != 1)
            {
                throw new VietstarException(ErrorCode.NotFound);
            }
        }
        var administrator = await access.LockAdministratorRoleAsync(cancellationToken).ConfigureAwait(false);
        await access.EnsureAdministratorRemainsAsync(administrator, cancellationToken).ConfigureAwait(false);
        await audit.AppendAsync("identity.role.unassigned", "identity.role_assignment", command.AssignmentId, cancellationToken).ConfigureAwait(false);
        return Unit.Value;
    }
}
