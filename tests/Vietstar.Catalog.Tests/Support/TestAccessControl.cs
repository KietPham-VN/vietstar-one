using System.Collections.Concurrent;
using Vietstar.Application;
using Vietstar.Catalog.Domain;
using Vietstar.Identity.Sessions;
using Vietstar.SharedKernel;

namespace Vietstar.Catalog.Tests.Support;

/// <summary>One permission check an authorizer or handler made.</summary>
public sealed record Demand(Guid? Principal, string Permission, AccessScope Scope, GrantLock Lock);

/// <summary>
/// Stands in for the identity module's PBAC: a permission set per principal, changed by the test, and a log of every
/// check. Anonymous callers are unauthenticated, service actors and unknown principals are refused, as the legacy
/// <c>require</c> did for callers without an active account.
/// </summary>
public sealed class TestAccessControl : IAccessControl
{
    public static readonly IReadOnlyList<string> AllCatalogPermissions =
    [
        CatalogPermissions.ProductsRead,
        CatalogPermissions.ProductsCreate,
        CatalogPermissions.ProductsUpdate,
        CatalogPermissions.ProductsPublish,
        CatalogPermissions.ProductsArchive,
        CatalogPermissions.PhotosManage,
        CatalogPermissions.SiteUpdate,
        CatalogPermissions.LeadsRead,
        CatalogPermissions.LeadsManage,
        CatalogPermissions.LeadsDelete,
    ];

    private readonly ConcurrentDictionary<Guid, HashSet<string>> _grants = new();
    private readonly ConcurrentQueue<Demand> _demands = new();

    /// <summary>When set, every check fails with this error (an unavailable access store).</summary>
    public ErrorCode? Failure { get; set; }

    public IReadOnlyList<Demand> Demands => [.. _demands];

    public void ClearDemands() => _demands.Clear();

    /// <summary>Registers an active principal holding exactly <paramref name="permissions"/>.</summary>
    public void Register(PrincipalId principal, IEnumerable<string> permissions) =>
        _grants[principal.Value] = [.. permissions];

    public void Grant(PrincipalId principal, string permission)
    {
        var set = _grants.GetOrAdd(principal.Value, _ => []);
        lock (set)
        {
            set.Add(permission);
        }
    }

    public void Revoke(PrincipalId principal, string permission)
    {
        if (_grants.TryGetValue(principal.Value, out var set))
        {
            lock (set)
            {
                set.Remove(permission);
            }
        }
    }

    public ValueTask RequireAsync(OperationContext context, string permission, AccessScope scope, GrantLock grantLock, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(context);
        var code = Check(context, permission, scope, grantLock);
        return code is { } error ? ValueTask.FromException(new VietstarException(error)) : ValueTask.CompletedTask;
    }

    public async ValueTask RequireAllAsync(
        OperationContext context, IReadOnlyCollection<string> permissions, AccessScope scope, GrantLock grantLock, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(permissions);
        foreach (var permission in permissions)
        {
            await RequireAsync(context, permission, scope, grantLock, cancellationToken).ConfigureAwait(false);
        }
    }

    public ValueTask<bool> HoldsAsync(OperationContext context, string permission, AccessScope scope, GrantLock grantLock, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(context);
        var code = Check(context, permission, scope, grantLock);
        return code switch
        {
            null => ValueTask.FromResult(true),
            ErrorCode.PermissionDenied or ErrorCode.Unauthenticated => ValueTask.FromResult(false),
            { } error => ValueTask.FromException<bool>(new VietstarException(error)),
        };
    }

    /// <summary>The catalog has Global grants only: every branch, or denied.</summary>
    public ValueTask<BranchAccess> BranchesAsync(OperationContext context, string permission, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(context);
        return Check(context, permission, AccessScope.Global, GrantLock.None) is { } error
            ? ValueTask.FromException<BranchAccess>(new VietstarException(error))
            : ValueTask.FromResult(BranchAccess.Everywhere);
    }

    private ErrorCode? Check(OperationContext context, string permission, AccessScope scope, GrantLock grantLock)
    {
        var principal = context.Actor.PrincipalIdOrNull;
        _demands.Enqueue(new Demand(principal?.Value, permission, scope, grantLock));
        if (Failure is { } failure)
        {
            return failure;
        }
        return context.Actor switch
        {
            Actor.AnonymousActor => ErrorCode.Unauthenticated,
            Actor.PrincipalActor p when _grants.TryGetValue(p.Id.Value, out var set) && scope == AccessScope.Global =>
                Holds(set, permission) ? null : ErrorCode.PermissionDenied,
            Actor.PrincipalActor => ErrorCode.Unauthenticated,
            _ => ErrorCode.PermissionDenied,
        };
    }

    private static bool Holds(HashSet<string> set, string permission)
    {
        lock (set)
        {
            return set.Contains(permission);
        }
    }
}

/// <summary>Browser sessions issued by the test: an opaque token per principal, presented as the session cookie.</summary>
public sealed class TestSessions : ISessionAuthenticator
{
    private readonly ConcurrentDictionary<string, PrincipalId> _sessions = new();

    public SecretToken Issue(PrincipalId principal)
    {
        var token = SecretToken.Generate();
        _sessions[token.Value] = principal;
        return token;
    }

    public Task<AuthenticatedSession?> AuthenticateAsync(SecretToken token, ClientInfo client, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(token);
        if (!_sessions.TryGetValue(token.Value, out var principal))
        {
            return Task.FromResult<AuthenticatedSession?>(null);
        }
        var now = DateTimeOffset.UtcNow;
        return Task.FromResult<AuthenticatedSession?>(
            new AuthenticatedSession(principal, SessionId.Generate(), now.AddHours(1), now.AddHours(8)));
    }

    public Task<AuthenticatedSession?> FindForSignOutAsync(SecretToken token, CancellationToken cancellationToken) =>
        AuthenticateAsync(token, new ClientInfo("", null), cancellationToken);
}
