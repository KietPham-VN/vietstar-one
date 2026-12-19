using Grpc.Core;
using Mediator;
using Vietstar.Identity.Features.GetCurrentUser;
using Vietstar.Identity.Features.Logout;
using Vietstar.Identity.Features.UpdateMyProfile;
using Vietstar.Identity.Sessions;
using Vietstar.Identity.V1;

namespace Vietstar.Transport.Grpc.Identity;

/// <summary>
/// Session-level RPCs of the browser session. Sign-in and credentials are handled by Keycloak through the
/// <c>/api/auth/*</c> endpoints.
/// </summary>
public sealed class AuthGrpcService(CallerAuthenticator auth, ISender sender, WebSecurity web, SessionOptions sessions)
    : AuthService.AuthServiceBase
{
    public override async Task<LogoutResponse> Logout(LogoutRequest request, ServerCallContext context)
    {
        await auth.CallerAsync(context, Csrf.Required).ConfigureAwait(false);
        await sender.Send(new Logout(All: false), context.CancellationToken).ConfigureAwait(false);
        IdentityProto.SetCookie(context, web.ClearCookie());
        return new LogoutResponse();
    }

    public override async Task<LogoutAllResponse> LogoutAll(LogoutAllRequest request, ServerCallContext context)
    {
        await auth.CallerAsync(context, Csrf.Required).ConfigureAwait(false);
        var revoked = await sender.Send(new Logout(All: true), context.CancellationToken).ConfigureAwait(false);
        IdentityProto.SetCookie(context, web.ClearCookie());
        return new LogoutAllResponse { RevokedSessions = revoked };
    }

    public override async Task<GetCurrentUserResponse> GetCurrentUser(GetCurrentUserRequest request, ServerCallContext context)
    {
        var caller = await auth.CallerAsync(context, Csrf.Exempt).ConfigureAwait(false);
        var current = await sender.Send(new GetCurrentUser(), context.CancellationToken).ConfigureAwait(false);
        var remaining = caller.Session.AbsoluteExpiresAt - global::System.DateTimeOffset.UtcNow;
        var response = new GetCurrentUserResponse
        {
            User = IdentityProto.User(current.User),
            CsrfToken = caller.Token.CsrfToken(),
            Session = new SessionLifetime
            {
                IdleTimeout = Conversions.ToDuration(sessions.IdleTimeout),
                AbsoluteRemaining = Conversions.ToDuration(remaining < global::System.TimeSpan.Zero ? global::System.TimeSpan.Zero : remaining),
            },
        };
        response.Permissions.AddRange(current.Grants.Select(IdentityProto.Effective));
        IdentityProto.NoStore(context);
        return response;
    }

    public override async Task<UpdateMyProfileResponse> UpdateMyProfile(UpdateMyProfileRequest request, ServerCallContext context)
    {
        await auth.CallerAsync(context, Csrf.Required).ConfigureAwait(false);
        var user = await sender.Send(new UpdateMyProfile(request.ExpectedVersion, request.DisplayName), context.CancellationToken).ConfigureAwait(false);
        return new UpdateMyProfileResponse { User = IdentityProto.User(user) };
    }
}
