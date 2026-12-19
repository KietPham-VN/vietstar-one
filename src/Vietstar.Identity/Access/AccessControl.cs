using Vietstar.Application;
using Vietstar.Identity.Domain;
using Vietstar.SharedKernel;

namespace Vietstar.Identity.Access;

/// <summary>
/// The central default-deny policy for every module (legacy <c>policy::require</c> / <c>require_all</c>), evaluated
/// in the caller's pipeline transaction. Scope arguments describe where the protected resource
/// lives; a grant authorizes it when the grant's own scope covers it. Codes outside the catalog never authorize.
/// </summary>
internal sealed class AccessControl(IdentityAccess access) : IAccessControl
{
    public async ValueTask RequireAsync(OperationContext context, string permission, AccessScope scope, GrantLock grantLock, CancellationToken cancellationToken) =>
        await RequireAllAsync(context, [permission], scope, grantLock, cancellationToken).ConfigureAwait(false);

    public async ValueTask RequireAllAsync(
        OperationContext context, IReadOnlyCollection<string> permissions, AccessScope scope, GrantLock grantLock, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(permissions);
        ArgumentNullException.ThrowIfNull(scope);
        var principal = Principal.FromContext(context);
        var known = permissions.Select(Permissions.Parse).ToList();
        if (known.Any(static permission => permission is null))
        {
            // Still authenticate first, so an expired session reports UNAUTHENTICATED as for any other request.
            await access.VerifyPrincipalAsync(principal, grantLock, cancellationToken).ConfigureAwait(false);
            throw new VietstarException(ErrorCode.PermissionDenied);
        }
        await access.RequireAllAsync(context, known!, ResourceScopes.Of(scope), grantLock, cancellationToken).ConfigureAwait(false);
    }

    public async ValueTask<BranchAccess> BranchesAsync(OperationContext context, string permission, CancellationToken cancellationToken)
    {
        if (Permissions.Parse(permission) is not { } known)
        {
            await access.VerifyPrincipalAsync(Principal.FromContext(context), GrantLock.None, cancellationToken).ConfigureAwait(false);
            throw new VietstarException(ErrorCode.PermissionDenied);
        }
        var (_, allowed) = await access.AllowedScopesAsync(context, known, cancellationToken).ConfigureAwait(false);
        // Warehouse and Resource grants reach no branch: with neither a Global nor a Branch grant, this denies.
        return allowed.Global ? BranchAccess.Everywhere : BranchAccess.At(allowed.Branches);
    }

    public async ValueTask<bool> HoldsAsync(OperationContext context, string permission, AccessScope scope, GrantLock grantLock, CancellationToken cancellationToken)
    {
        try
        {
            await RequireAsync(context, permission, scope, grantLock, cancellationToken).ConfigureAwait(false);
            return true;
        }
        catch (VietstarException error) when (error.Code == ErrorCode.PermissionDenied && context.Actor is Actor.PrincipalActor)
        {
            return false;
        }
    }
}
