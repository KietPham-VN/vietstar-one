using Vietstar.Application;
using Vietstar.Database;
using Vietstar.SharedKernel;

namespace Vietstar.Operations;

// ADR 0014, points 3 and 4: every request of the module declares its scope with exactly one of these markers, and its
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

/// <summary>A company-wide request (managing company master data or branches); checked at Global.</summary>
public interface ICompanyRequest;

/// <summary>
/// A request served to whoever holds its permission at Global or at one or more branches (ADR 0014, point 3): a list
/// that spans branches, filtered in SQL to the caller's branches, or a read of company master data, which every branch
/// uses and which holds no branch data.
/// </summary>
public interface IAnyBranchRequest;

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

    /// <summary>The branches in which the caller holds the permission; PERMISSION_DENIED when none (any-branch lists).</summary>
    public static async ValueTask<BranchAccess> BranchesAsync(
        IAccessControl access, OperationContext context, string permission, CancellationToken cancellationToken)
    {
        Staff(context);
        return await access.BranchesAsync(context, permission, cancellationToken).ConfigureAwait(false);
    }

    /// <summary>
    /// A read of company master data: the permission at Global, or at one or more branches of which one is active. An
    /// employee whose branches are all deactivated reads nothing (ADR 0014, point 9).
    /// </summary>
    public static async ValueTask RequireAtActiveBranchAsync(
        IAccessControl access, DatabaseSession session, OperationContext context, string permission, CancellationToken cancellationToken)
    {
        var branches = await BranchesAsync(access, context, permission, cancellationToken).ConfigureAwait(false);
        if (branches.All)
        {
            return;
        }
        await using var command = session.Sql("SELECT EXISTS (SELECT 1 FROM operations_branches WHERE id = ANY($1) AND status = 'active')")
            .With(branches.Branches.ToArray());
        if (await command.ExecuteScalarAsync(cancellationToken).ConfigureAwait(false) is not true)
        {
            throw new VietstarException(ErrorCode.PermissionDenied);
        }
    }

    public static async ValueTask RequireCompanyAsync(
        IAccessControl access, OperationContext context, string permission, GrantLock grantLock, CancellationToken cancellationToken)
    {
        Staff(context);
        await access.RequireAsync(context, permission, AccessScope.Global, grantLock, cancellationToken).ConfigureAwait(false);
    }
}
