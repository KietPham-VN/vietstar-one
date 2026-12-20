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
    /// <summary>The worker's catalog housekeeping (expired leads). Never reachable over the network.</summary>
    public static readonly PrincipalId Maintenance = PrincipalId.From(Guid.Parse("01938000-0000-7000-8000-0000000000c1"));

    public static OperationContext MaintenanceContext() => OperationContext.System(Actor.Service(Maintenance));

    /// <summary>Only the catalog maintenance principal passes; anyone else gets UNAUTHENTICATED or PERMISSION_DENIED.</summary>
    public static void RequireMaintenance(OperationContext context)
    {
        if (context.Actor is not Actor.ServiceActor service || service.Id != Maintenance)
        {
            throw new VietstarException(context.Actor is Actor.AnonymousActor ? ErrorCode.Unauthenticated : ErrorCode.PermissionDenied);
        }
    }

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
