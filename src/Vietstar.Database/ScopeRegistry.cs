using Vietstar.Application;

namespace Vietstar.Database;

/// <summary>
/// Confirms that a non-global scope names a real, current resource before a grant is created at it, and that the
/// permissions granted there belong to it (ADR 0014, point 2). Each module that owns a kind of scope registers one;
/// Identity accepts the global scope itself and refuses a scope no registry accepts, so Warehouse and Resource scopes,
/// which have no registry, stay refused.
/// </summary>
public interface IScopeRegistry
{
    /// <summary>
    /// True when the scope names a resource of this registry's kind that accepts new grants, and every one of
    /// <paramref name="permissions"/> is meaningful there (a branch accepts its module's permissions, never an identity
    /// one, so that granting at a branch cannot delegate administration).
    /// </summary>
    Task<bool> AcceptsAsync(DatabaseSession session, AccessScope scope, IReadOnlyCollection<string> permissions, CancellationToken cancellationToken);
}

/// <summary>The registered registries, asked in turn.</summary>
public static class ScopeRegistries
{
    /// <summary>True for the global scope, or when one of <paramref name="registries"/> accepts the scope and permissions.</summary>
    public static async Task<bool> AcceptAsync(
        IEnumerable<IScopeRegistry> registries, DatabaseSession session, AccessScope scope, IReadOnlyCollection<string> permissions,
        CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(registries);
        ArgumentNullException.ThrowIfNull(scope);
        ArgumentNullException.ThrowIfNull(permissions);
        if (scope is AccessScope.GlobalScope)
        {
            return true;
        }
        foreach (var registry in registries)
        {
            if (await registry.AcceptsAsync(session, scope, permissions, cancellationToken).ConfigureAwait(false))
            {
                return true;
            }
        }
        return false;
    }
}
