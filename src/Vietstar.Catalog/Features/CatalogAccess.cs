using Vietstar.Application;
using Vietstar.SharedKernel;

namespace Vietstar.Catalog.Features;

/// <summary>
/// Default-deny catalog authorization at global scope (catalog resources are global). Staff commands pass
/// <see cref="GrantLock.Shared"/> so a concurrent revocation cannot interleave with them; queries pass
/// <see cref="GrantLock.None"/>.
/// </summary>
internal static class CatalogAccess
{
    /// <summary>The authenticated staff member; catalog staff work is never anonymous nor done by a service.</summary>
    public static Guid Staff(OperationContext context) => context.Actor switch
    {
        Actor.PrincipalActor principal => principal.Id.Value,
        Actor.ServiceActor => throw new VietstarException(ErrorCode.PermissionDenied),
        _ => throw new VietstarException(ErrorCode.Unauthenticated),
    };

    public static async ValueTask RequireAsync(
        IAccessControl access, OperationContext context, string permission, GrantLock grantLock, CancellationToken cancellationToken)
    {
        Staff(context);
        await access.RequireAsync(context, permission, AccessScope.Global, grantLock, cancellationToken).ConfigureAwait(false);
    }

    /// <summary>
    /// Staff product commands return the whole product, drafts included, so each also requires the permission to
    /// read products.
    /// </summary>
    public static async ValueTask RequireWithReadAsync(
        IAccessControl access, OperationContext context, string permission, GrantLock grantLock, CancellationToken cancellationToken)
    {
        Staff(context);
        await access.RequireAllAsync(
            context, [permission, Domain.CatalogPermissions.ProductsRead], AccessScope.Global, grantLock, cancellationToken).ConfigureAwait(false);
    }
}
