using Vietstar.Application;
using Vietstar.Database;
using Vietstar.Identity.Access;
using Vietstar.Identity.Domain;
using Vietstar.Identity.Views;
using Vietstar.SharedKernel;

namespace Vietstar.Identity.Features.GetUser;

/// <summary>One user account.</summary>
public sealed record GetUser(Guid UserId) : IAppQuery<UserView>
{
    static string IAppQuery<UserView>.Name => "identity.users.get";
}

internal sealed class GetUserAuthorizer(IdentityAccess access) : IRequestAuthorizer<GetUser>
{
    public async ValueTask AuthorizeAsync(GetUser request, OperationContext context, CancellationToken cancellationToken) =>
        await access.RequireAsync(context, Permissions.UsersRead, GrantLock.None, cancellationToken).ConfigureAwait(false);
}

internal sealed class GetUserHandler(DatabaseSession session) : Mediator.IQueryHandler<GetUser, UserView>
{
    public async ValueTask<UserView> Handle(GetUser query, CancellationToken cancellationToken) =>
        await IdentityViews.LoadUserAsync(session, query.UserId, cancellationToken).ConfigureAwait(false)
            ?? throw new VietstarException(ErrorCode.NotFound);
}
