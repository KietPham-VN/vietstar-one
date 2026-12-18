using Vietstar.Application;
using Vietstar.SharedKernel;

namespace Vietstar.Operations;

// ADR 0014, point 4: every request of the module declares its scope with exactly one of these markers, and its
// authorizer checks there. An architecture test enforces one marker per request.

/// <summary>A request that names its branch; checked at that branch.</summary>
public interface IBranchRequest
{
    Guid BranchId { get; }
}

/// <summary>
/// A request that names a resource belonging to a branch (an order, a line). Its authorizer reads the resource's stored
/// branch inside the transaction and checks there; a branch sent by the client is never used.
/// </summary>
public interface IBranchResourceRequest;

/// <summary>A company-wide request (company master data); checked at Global.</summary>
public interface ICompanyRequest;

/// <summary>The authorizer side of ADR 0014: staff principals only, checks at the branch, fail closed.</summary>
internal static class OperationsAccess
{
    /// <summary>The acting staff principal. Anonymous callers are unauthenticated; service actors are refused.</summary>
    public static Guid Staff(OperationContext context) => context.Actor switch
    {
        Actor.PrincipalActor principal => principal.Id.Value,
        Actor.ServiceActor => throw new VietstarException(ErrorCode.PermissionDenied),
        _ => throw new VietstarException(ErrorCode.Unauthenticated),
    };

    public static async ValueTask RequireAtBranchAsync(
        IAccessControl access, OperationContext context, string permission, Guid branch, GrantLock grantLock, CancellationToken cancellationToken)
    {
        Staff(context);
        await access.RequireAsync(context, permission, AccessScope.Branch(branch), grantLock, cancellationToken).ConfigureAwait(false);
    }

    /// <summary>
    /// Checks at the branch the resource belongs to. When the resource does not exist (<paramref name="branch"/> is
    /// null), checks at Global: a Global holder then gets NOT_FOUND from the handler, anyone else PERMISSION_DENIED, so
    /// nothing reveals whether a resource of an unreachable branch exists (ADR 0014, point 5).
    /// </summary>
    public static async ValueTask RequireForResourceAsync(
        IAccessControl access, OperationContext context, string permission, Guid? branch, GrantLock grantLock, CancellationToken cancellationToken)
    {
        Staff(context);
        var scope = branch is { } id ? AccessScope.Branch(id) : AccessScope.Global;
        await access.RequireAsync(context, permission, scope, grantLock, cancellationToken).ConfigureAwait(false);
    }

    public static async ValueTask RequireCompanyAsync(
        IAccessControl access, OperationContext context, string permission, GrantLock grantLock, CancellationToken cancellationToken)
    {
        Staff(context);
        await access.RequireAsync(context, permission, AccessScope.Global, grantLock, cancellationToken).ConfigureAwait(false);
    }
}
