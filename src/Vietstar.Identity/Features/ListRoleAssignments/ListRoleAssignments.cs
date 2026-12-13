using Vietstar.Application;
using Vietstar.Database;
using Vietstar.Identity.Access;
using Vietstar.Identity.Domain;
using Vietstar.Identity.Views;
using Vietstar.SharedKernel;

namespace Vietstar.Identity.Features.ListRoleAssignments;

/// <summary>A user's live role assignments, oldest first (at most 500).</summary>
public sealed record ListRoleAssignments(Guid UserId) : IAppQuery<IReadOnlyList<AssignmentView>>
{
    static string IAppQuery<IReadOnlyList<AssignmentView>>.Name => "identity.roles.list_assignments";
}

internal sealed class ListRoleAssignmentsAuthorizer(IdentityAccess access) : IRequestAuthorizer<ListRoleAssignments>
{
    public async ValueTask AuthorizeAsync(ListRoleAssignments request, OperationContext context, CancellationToken cancellationToken) =>
        await access.RequireAsync(context, Permissions.RolesRead, GrantLock.None, cancellationToken).ConfigureAwait(false);
}

internal sealed class ListRoleAssignmentsHandler(DatabaseSession session) : Mediator.IQueryHandler<ListRoleAssignments, IReadOnlyList<AssignmentView>>
{
    public async ValueTask<IReadOnlyList<AssignmentView>> Handle(ListRoleAssignments query, CancellationToken cancellationToken) =>
        await IdentityViews.ListAssignmentsAsync(session, query.UserId, cancellationToken).ConfigureAwait(false);
}
