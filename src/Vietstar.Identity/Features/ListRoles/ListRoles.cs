using Vietstar.Application;
using Vietstar.Database;
using Vietstar.Identity.Access;
using Vietstar.Identity.Domain;
using Vietstar.Identity.Views;
using Vietstar.SharedKernel;

namespace Vietstar.Identity.Features.ListRoles;

/// <summary>Live roles: system roles first, then by name (at most 500).</summary>
public sealed record ListRoles : IAppQuery<IReadOnlyList<RoleView>>
{
    static string IAppQuery<IReadOnlyList<RoleView>>.Name => "identity.roles.list";
}

internal sealed class ListRolesAuthorizer(IdentityAccess access) : IRequestAuthorizer<ListRoles>
{
    public async ValueTask AuthorizeAsync(ListRoles request, OperationContext context, CancellationToken cancellationToken) =>
        await access.RequireAsync(context, Permissions.RolesRead, GrantLock.None, cancellationToken).ConfigureAwait(false);
}

internal sealed class ListRolesHandler(DatabaseSession session) : Mediator.IQueryHandler<ListRoles, IReadOnlyList<RoleView>>
{
    public async ValueTask<IReadOnlyList<RoleView>> Handle(ListRoles query, CancellationToken cancellationToken) =>
        await IdentityViews.ListRolesAsync(session, cancellationToken).ConfigureAwait(false);
}
