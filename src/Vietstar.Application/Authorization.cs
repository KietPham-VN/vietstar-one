using Vietstar.SharedKernel;

namespace Vietstar.Application;

/// <summary>
/// The authorization policy of exactly one command or query. It runs inside the request's transaction
/// (so grant checks see the same snapshot and can lock rows) before any idempotent replay and before the
/// handler. A request without exactly one registered authorizer is refused (fail-closed).
/// </summary>
public interface IRequestAuthorizer<in TRequest>
{
    ValueTask AuthorizeAsync(TRequest request, OperationContext context, CancellationToken cancellationToken);
}

/// <summary>Base for authorizers of public, anonymous requests. Using it is an explicit, reviewable decision.</summary>
public abstract class AllowAnonymous<TRequest> : IRequestAuthorizer<TRequest>
{
    public ValueTask AuthorizeAsync(TRequest request, OperationContext context, CancellationToken cancellationToken) =>
        ValueTask.CompletedTask;
}

/// <summary>How permission checks lock the grant rows they read.</summary>
public enum GrantLock
{
    /// <summary>Plain snapshot read (queries).</summary>
    None,

    /// <summary><c>FOR SHARE</c>: a concurrent revocation waits for this transaction (commands).</summary>
    Shared,
}

/// <summary>
/// Where a permission applies. Only <see cref="Global"/> is registered today; other scopes are refused by
/// the identity module, as in the legacy implementation.
/// </summary>
public abstract record AccessScope
{
    private AccessScope() { }

    public static readonly AccessScope Global = new GlobalScope();

    public static AccessScope Branch(Guid id) => new BranchScope(id);

    public static AccessScope Warehouse(Guid id) => new WarehouseScope(id);

    public static AccessScope Resource(string type, Guid id) => new ResourceScope(type, id);

    public sealed record GlobalScope : AccessScope;

    public sealed record BranchScope(Guid Id) : AccessScope;

    public sealed record WarehouseScope(Guid Id) : AccessScope;

    public sealed record ResourceScope(string Type, Guid Id) : AccessScope;
}

/// <summary>
/// The identity module's business-authorization contract for other modules. Implemented by Identity;
/// checks run in the current pipeline transaction against live grants (never token claims).
/// </summary>
public interface IAccessControl
{
    /// <summary>Throws <see cref="ErrorCode.Unauthenticated"/> or <see cref="ErrorCode.PermissionDenied"/> unless the actor holds the permission.</summary>
    ValueTask RequireAsync(OperationContext context, string permission, AccessScope scope, GrantLock grantLock, CancellationToken cancellationToken);

    /// <summary>Requires every listed permission.</summary>
    ValueTask RequireAllAsync(
        OperationContext context, IReadOnlyCollection<string> permissions, AccessScope scope, GrantLock grantLock, CancellationToken cancellationToken);

    /// <summary>True when the actor holds the permission; never throws for a missing grant.</summary>
    ValueTask<bool> HoldsAsync(OperationContext context, string permission, AccessScope scope, GrantLock grantLock, CancellationToken cancellationToken);
}
