using Grpc.Core;
using Mediator;
using Vietstar.Identity.Features.ListOwnSessions;
using Vietstar.Identity.Features.RevokeOwnSession;
using Vietstar.Identity.Features.RevokeUserSessions;
using Vietstar.Identity.V1;

namespace Vietstar.Transport.Grpc.Identity;

public sealed class SessionGrpcService(CallerAuthenticator auth, ISender sender) : SessionService.SessionServiceBase
{
    public override async Task<ListSessionsResponse> ListSessions(ListSessionsRequest request, ServerCallContext context)
    {
        await auth.CallerAsync(context, Csrf.Required).ConfigureAwait(false);
        var own = await sender.Send(new ListOwnSessions(), context.CancellationToken).ConfigureAwait(false);
        var response = new ListSessionsResponse();
        response.Sessions.AddRange(own.Sessions.Select(s => new Session
        {
            Id = s.Id.ToString(),
            Kind = s.Kind == "browser" ? SessionKind.Browser : SessionKind.Unspecified,
            CreatedAt = Conversions.ToTimestamp(s.CreatedAt),
            LastSeenAt = Conversions.ToTimestamp(s.LastSeenAt),
            IdleExpiresAt = Conversions.ToTimestamp(s.IdleExpiresAt),
            AbsoluteExpiresAt = Conversions.ToTimestamp(s.AbsoluteExpiresAt),
            UserAgent = s.UserAgent,
            Current = s.Id == own.CurrentSessionId,
        }));
        return response;
    }

    public override async Task<RevokeSessionResponse> RevokeSession(RevokeSessionRequest request, ServerCallContext context)
    {
        await auth.CallerAsync(context, Csrf.Required).ConfigureAwait(false);
        await sender.Send(new RevokeOwnSession(Conversions.Uuid(request.SessionId)), context.CancellationToken).ConfigureAwait(false);
        return new RevokeSessionResponse();
    }

    public override async Task<RevokeUserSessionsResponse> RevokeUserSessions(RevokeUserSessionsRequest request, ServerCallContext context)
    {
        await auth.CallerAsync(context, Csrf.Required).ConfigureAwait(false);
        var revoked = await sender.Send(new RevokeUserSessions(Conversions.Uuid(request.UserId)), context.CancellationToken).ConfigureAwait(false);
        return new RevokeUserSessionsResponse { RevokedSessions = revoked };
    }
}
