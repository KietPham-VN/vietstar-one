using Vietstar.Application;
using Vietstar.Database;
using Vietstar.Identity.Access;
using Vietstar.Identity.Domain;
using Vietstar.Identity.Views;
using Vietstar.SharedKernel;

namespace Vietstar.Identity.Features.GetRole;

/// <summary>One live role.</summary>
public sealed record GetRole(Guid RoleId) : IAppQuery<RoleView>
{
    static string IAppQuery<RoleView>.Name => "identity.roles.get";
}

internal sealed class GetRoleAuthorizer(IdentityAccess access) : IRequestAuthorizer<GetRole>
{
    public async ValueTask AuthorizeAsync(GetRole request, OperationContext context, CancellationToken cancellationToken) =>
        await access.RequireAsync(context, Permissions.RolesRead, GrantLock.None, cancellationToken).ConfigureAwait(false);
}

internal sealed class GetRoleHandler(DatabaseSession session) : Mediator.IQueryHandler<GetRole, RoleView>
{
    public async ValueTask<RoleView> Handle(GetRole query, CancellationToken cancellationToken) =>
        await IdentityViews.LoadRoleAsync(session, query.RoleId, cancellationToken).ConfigureAwait(false)
            ?? throw new VietstarException(ErrorCode.NotFound);
}
