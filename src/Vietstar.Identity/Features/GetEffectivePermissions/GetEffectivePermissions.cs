using Vietstar.Application;
using Vietstar.Identity.Access;
using Vietstar.Identity.Domain;
using Vietstar.SharedKernel;

namespace Vietstar.Identity.Features.GetEffectivePermissions;

/// <summary>A user's live grants with their sources. Anyone may read their own; others need <c>identity.permissions.read</c>.</summary>
public sealed record GetEffectivePermissions(Guid UserId) : IAppQuery<IReadOnlyList<EffectiveGrant>>
{
    static string IAppQuery<IReadOnlyList<EffectiveGrant>>.Name => "identity.permissions.effective";
}

internal sealed class GetEffectivePermissionsAuthorizer(IdentityAccess access) : IRequestAuthorizer<GetEffectivePermissions>
{
    public async ValueTask AuthorizeAsync(GetEffectivePermissions request, OperationContext context, CancellationToken cancellationToken)
    {
        if (Principal.FromContext(context).UserId == request.UserId)
        {
            await access.RequireSelfAsync(context, GrantLock.None, cancellationToken).ConfigureAwait(false);
        }
        else
        {
            await access.RequireAsync(context, Permissions.PermissionsRead, GrantLock.None, cancellationToken).ConfigureAwait(false);
        }
    }
}

internal sealed class GetEffectivePermissionsHandler(IdentityAccess access) : Mediator.IQueryHandler<GetEffectivePermissions, IReadOnlyList<EffectiveGrant>>
{
    public async ValueTask<IReadOnlyList<EffectiveGrant>> Handle(GetEffectivePermissions query, CancellationToken cancellationToken) =>
        UuidV7.IsValid(query.UserId)
            ? await access.EffectiveGrantsAsync(query.UserId, GrantLock.None, cancellationToken).ConfigureAwait(false)
            : throw new VietstarException(ErrorCode.NotFound);
}
