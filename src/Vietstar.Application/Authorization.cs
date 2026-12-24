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
/// Where a permission applies. Global and Branch are accepted (a Branch through the registry of the module that owns
/// branches, ADR 0014); Warehouse and Resource have no registry and are refused when a grant is created.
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

    /// <summary>
    /// The branches in which the actor holds the permission (ADR 0014, point 3): every branch for a Global grant, else
    /// the branches of its Branch grants. Throws <see cref="ErrorCode.PermissionDenied"/> when there is none. For
    /// queries: it reads without locking.
    /// </summary>
    ValueTask<BranchAccess> BranchesAsync(OperationContext context, string permission, CancellationToken cancellationToken);
}

/// <summary>The branches a permission reaches: every branch (<see cref="All"/>), or the listed ones.</summary>
public sealed record BranchAccess
{
    private BranchAccess(bool all, IReadOnlyList<Guid> branches)
    {
        All = all;
        Branches = branches;
    }

    public static readonly BranchAccess Everywhere = new(true, []);

    /// <summary>The listed branches; denies when the list is empty.</summary>
    public static BranchAccess At(IEnumerable<Guid> branches)
    {
        Guid[] list = [.. (branches ?? throw new ArgumentNullException(nameof(branches))).Distinct().Order()];
        return list.Length == 0 ? throw new VietstarException(ErrorCode.PermissionDenied) : new BranchAccess(false, list);
    }

    /// <summary>A Global grant: every branch, current and future.</summary>
    public bool All { get; }

    /// <summary>The branches of Branch grants; empty when <see cref="All"/>.</summary>
    public IReadOnlyList<Guid> Branches { get; }

    public bool Covers(Guid branch) => All || Branches.Contains(branch);

    public bool Equals(BranchAccess? other) => other is not null && All == other.All && Branches.SequenceEqual(other.Branches);

    public override int GetHashCode() => HashCode.Combine(All, Branches.Count);
}

/// <summary>
/// Display names of staff for screens of other modules (audit trails, shift reports), implemented by Identity (ADR
/// 0012). Names only: no other personal data leaves the identity module this way.
/// </summary>
public interface IStaffDirectory
{
    /// <summary>The display name of each known user among <paramref name="users"/>; unknown identifiers are absent.</summary>
    ValueTask<IReadOnlyDictionary<Guid, string>> DisplayNamesAsync(IReadOnlyCollection<Guid> users, CancellationToken cancellationToken);

    /// <summary>
    /// The users whose display name matches a lower-case LIKE pattern (<see cref="TextFilter.Pattern"/>), or every user
    /// without one. For filtering records the caller may already read, never for showing who exists.
    /// </summary>
    ValueTask<Guid[]> FindAsync(string? namePattern, CancellationToken cancellationToken);
}
