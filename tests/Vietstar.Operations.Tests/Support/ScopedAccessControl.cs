using System.Collections.Concurrent;
using Vietstar.Application;
using Vietstar.SharedKernel;

namespace Vietstar.Operations.Tests.Support;

/// <summary>One permission check an authorizer made.</summary>
public sealed record Demand(Guid? Principal, string Permission, AccessScope? Scope);

/// <summary>
/// Stands in for the identity module's PBAC with the same coverage rule (<c>Grants.Covers</c>): a Global grant covers
/// every scope, a Branch grant only its own branch. Unlike production in 06.1, it can hold Branch grants, which lets the
/// tests prove that every authorizer checks the right branch before branch grants exist (ADR 0014). The real policy is
/// exercised by <c>RealPolicyTests</c>.
/// </summary>
public sealed class ScopedAccessControl : IAccessControl
{
    private readonly ConcurrentDictionary<Guid, ConcurrentDictionary<(string, AccessScope), bool>> _grants = new();
    private readonly ConcurrentQueue<Demand> _demands = new();

    public IReadOnlyList<Demand> Demands => [.. _demands];

    public void ClearDemands() => _demands.Clear();

    public void Register(PrincipalId principal) => _grants.TryAdd(principal.Value, new());

    public void Grant(PrincipalId principal, AccessScope scope, params string[] permissions)
    {
        var grants = _grants.GetOrAdd(principal.Value, _ => new());
        foreach (var permission in permissions)
        {
            grants[(permission, scope)] = true;
        }
    }

    public void Revoke(PrincipalId principal, AccessScope scope, string permission)
    {
        if (_grants.TryGetValue(principal.Value, out var grants))
        {
            grants.TryRemove((permission, scope), out _);
        }
    }

    public ValueTask RequireAsync(OperationContext context, string permission, AccessScope scope, GrantLock grantLock, CancellationToken cancellationToken) =>
        Check(context, permission, scope) is { } error ? ValueTask.FromException(new VietstarException(error)) : ValueTask.CompletedTask;

    public async ValueTask RequireAllAsync(
        OperationContext context, IReadOnlyCollection<string> permissions, AccessScope scope, GrantLock grantLock, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(permissions);
        foreach (var permission in permissions)
        {
            await RequireAsync(context, permission, scope, grantLock, cancellationToken).ConfigureAwait(false);
        }
    }

    public ValueTask<bool> HoldsAsync(OperationContext context, string permission, AccessScope scope, GrantLock grantLock, CancellationToken cancellationToken) =>
        Check(context, permission, scope) switch
        {
            null => ValueTask.FromResult(true),
            ErrorCode.PermissionDenied => ValueTask.FromResult(false),
            { } error => ValueTask.FromException<bool>(new VietstarException(error)),
        };

    public ValueTask<BranchAccess> BranchesAsync(OperationContext context, string permission, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(context);
        _demands.Enqueue(new Demand(context.Actor.PrincipalIdOrNull?.Value, permission, null));
        return context.Actor switch
        {
            Actor.PrincipalActor p when _grants.TryGetValue(p.Id.Value, out var grants) =>
                grants.ContainsKey((permission, AccessScope.Global))
                    ? ValueTask.FromResult(BranchAccess.Everywhere)
                    : ValueTask.FromResult(BranchAccess.At(grants.Keys
                        .Where(k => k.Item1 == permission && k.Item2 is AccessScope.BranchScope)
                        .Select(k => ((AccessScope.BranchScope)k.Item2).Id))),
            Actor.ServiceActor => ValueTask.FromException<BranchAccess>(new VietstarException(ErrorCode.PermissionDenied)),
            _ => ValueTask.FromException<BranchAccess>(new VietstarException(ErrorCode.Unauthenticated)),
        };
    }

    private ErrorCode? Check(OperationContext context, string permission, AccessScope scope)
    {
        ArgumentNullException.ThrowIfNull(context);
        _demands.Enqueue(new Demand(context.Actor.PrincipalIdOrNull?.Value, permission, scope));
        return context.Actor switch
        {
            Actor.PrincipalActor p when _grants.TryGetValue(p.Id.Value, out var grants) =>
                grants.ContainsKey((permission, AccessScope.Global)) || grants.ContainsKey((permission, scope)) ? null : ErrorCode.PermissionDenied,
            Actor.ServiceActor => ErrorCode.PermissionDenied,
            _ => ErrorCode.Unauthenticated,
        };
    }
}
