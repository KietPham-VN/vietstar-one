using Vietstar.Application;
using Vietstar.Database;
using Vietstar.Identity.Access;
using Vietstar.Identity.Sessions;
using Vietstar.Identity.Views;
using Vietstar.SharedKernel;

namespace Vietstar.Identity.Features.ListOwnSessions;

public sealed record OwnSessions(IReadOnlyList<SessionView> Sessions, Guid CurrentSessionId);

/// <summary>The caller's live sessions, newest first (at most 100).</summary>
public sealed record ListOwnSessions : IAppQuery<OwnSessions>
{
    static string IAppQuery<OwnSessions>.Name => "identity.sessions.list_own";
}

internal sealed class ListOwnSessionsAuthorizer(IdentityAccess access) : IRequestAuthorizer<ListOwnSessions>
{
    public async ValueTask AuthorizeAsync(ListOwnSessions request, OperationContext context, CancellationToken cancellationToken) =>
        await access.RequireSelfAsync(context, GrantLock.None, cancellationToken).ConfigureAwait(false);
}

internal sealed class ListOwnSessionsHandler(DatabaseSession session, IRequestContext requestContext) : Mediator.IQueryHandler<ListOwnSessions, OwnSessions>
{
    public async ValueTask<OwnSessions> Handle(ListOwnSessions query, CancellationToken cancellationToken)
    {
        var principal = Principal.FromContext(requestContext.Current);
        return new OwnSessions(await SessionStore.ListLiveAsync(session, principal.UserId, cancellationToken).ConfigureAwait(false), principal.SessionId);
    }
}
