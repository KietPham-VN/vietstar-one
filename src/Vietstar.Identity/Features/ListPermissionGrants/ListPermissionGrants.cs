using Vietstar.Application;
using Vietstar.Database;
using Vietstar.Identity.Access;
using Vietstar.Identity.Domain;
using Vietstar.Identity.Views;
using Vietstar.SharedKernel;

namespace Vietstar.Identity.Features.ListPermissionGrants;

/// <summary>A user's live direct grants, by code (at most 500).</summary>
public sealed record ListPermissionGrants(Guid UserId) : IAppQuery<IReadOnlyList<GrantView>>
{
    static string IAppQuery<IReadOnlyList<GrantView>>.Name => "identity.permissions.list_grants";
}

internal sealed class ListPermissionGrantsAuthorizer(IdentityAccess access) : IRequestAuthorizer<ListPermissionGrants>
{
    public async ValueTask AuthorizeAsync(ListPermissionGrants request, OperationContext context, CancellationToken cancellationToken) =>
        await access.RequireAsync(context, Permissions.PermissionsRead, GrantLock.None, cancellationToken).ConfigureAwait(false);
}

internal sealed class ListPermissionGrantsHandler(DatabaseSession session) : Mediator.IQueryHandler<ListPermissionGrants, IReadOnlyList<GrantView>>
{
    public async ValueTask<IReadOnlyList<GrantView>> Handle(ListPermissionGrants query, CancellationToken cancellationToken) =>
        await IdentityViews.ListGrantsAsync(session, query.UserId, cancellationToken).ConfigureAwait(false);
}
