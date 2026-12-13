using Vietstar.Application;
using Vietstar.Identity.Access;
using Vietstar.Identity.Domain;
using Vietstar.SharedKernel;

namespace Vietstar.Identity.Features.ListPermissions;

/// <summary>The permission catalog, sorted by code.</summary>
public sealed record ListPermissions : IAppQuery<IReadOnlyList<PermissionEntry>>
{
    static string IAppQuery<IReadOnlyList<PermissionEntry>>.Name => "identity.permissions.list";
}

internal sealed class ListPermissionsAuthorizer(IdentityAccess access) : IRequestAuthorizer<ListPermissions>
{
    public async ValueTask AuthorizeAsync(ListPermissions request, OperationContext context, CancellationToken cancellationToken) =>
        await access.RequireAsync(context, Permissions.PermissionsRead, GrantLock.None, cancellationToken).ConfigureAwait(false);
}

internal sealed class ListPermissionsHandler : Mediator.IQueryHandler<ListPermissions, IReadOnlyList<PermissionEntry>>
{
    public ValueTask<IReadOnlyList<PermissionEntry>> Handle(ListPermissions query, CancellationToken cancellationToken) =>
        ValueTask.FromResult<IReadOnlyList<PermissionEntry>>(Permissions.All.OrderBy(static p => p.Code, StringComparer.Ordinal).ToList());
}
