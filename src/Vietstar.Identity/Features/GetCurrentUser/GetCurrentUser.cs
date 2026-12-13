using Vietstar.Application;
using Vietstar.Database;
using Vietstar.Identity.Access;
using Vietstar.Identity.Domain;
using Vietstar.Identity.Views;
using Vietstar.SharedKernel;

namespace Vietstar.Identity.Features.GetCurrentUser;

/// <summary>The signed-in user with permissions recomputed from the database on every call.</summary>
public sealed record CurrentUser(UserView User, IReadOnlyList<EffectiveGrant> Grants, Guid SessionId);

public sealed record GetCurrentUser : IAppQuery<CurrentUser>
{
    static string IAppQuery<CurrentUser>.Name => "identity.current_user";
}

internal sealed class GetCurrentUserAuthorizer(IdentityAccess access) : IRequestAuthorizer<GetCurrentUser>
{
    public async ValueTask AuthorizeAsync(GetCurrentUser request, OperationContext context, CancellationToken cancellationToken) =>
        await access.RequireSelfAsync(context, GrantLock.None, cancellationToken).ConfigureAwait(false);
}

internal sealed class GetCurrentUserHandler(DatabaseSession session, IdentityAccess access, IRequestContext requestContext)
    : Mediator.IQueryHandler<GetCurrentUser, CurrentUser>
{
    public async ValueTask<CurrentUser> Handle(GetCurrentUser query, CancellationToken cancellationToken)
    {
        var principal = Principal.FromContext(requestContext.Current);
        var user = await IdentityViews.LoadUserAsync(session, principal.UserId, cancellationToken).ConfigureAwait(false)
            ?? throw new VietstarException(ErrorCode.Unauthenticated);
        var grants = await access.EffectiveGrantsAsync(principal.UserId, GrantLock.None, cancellationToken).ConfigureAwait(false);
        return new CurrentUser(user, grants, principal.SessionId);
    }
}
