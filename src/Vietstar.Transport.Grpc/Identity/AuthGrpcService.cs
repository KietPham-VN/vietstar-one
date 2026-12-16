using Grpc.Core;
using Mediator;
using Vietstar.Identity.Features.GetCurrentUser;
using Vietstar.Identity.Features.Logout;
using Vietstar.Identity.Sessions;
using Vietstar.Identity.V1;

namespace Vietstar.Transport.Grpc.Identity;

/// <summary>
/// Session-level authentication RPCs. Credentials are handled by Keycloak through the <c>/api/auth/*</c>
/// endpoints, so the password RPCs (deprecated in the contract) answer UNIMPLEMENTED.
/// </summary>
public sealed class AuthGrpcService(CallerAuthenticator auth, ISender sender, WebSecurity web, SessionOptions sessions)
    : AuthService.AuthServiceBase
{
    private static RpcException Unimplemented() => new(new Status(StatusCode.Unimplemented, "sign-in is handled by the identity provider"));

    [global::System.Obsolete("Deprecated in the contract; sign-in is handled by Keycloak through /api/auth.")]
    public override Task<LoginResponse> Login(LoginRequest request, ServerCallContext context) => throw Unimplemented();

    [global::System.Obsolete("Deprecated in the contract; sign-in is handled by Keycloak through /api/auth.")]
    public override Task<NativeLoginResponse> NativeLogin(NativeLoginRequest request, ServerCallContext context) => throw Unimplemented();

    [global::System.Obsolete("Deprecated in the contract; sign-in is handled by Keycloak through /api/auth.")]
    public override Task<ChangePasswordResponse> ChangePassword(ChangePasswordRequest request, ServerCallContext context) => throw Unimplemented();

    [global::System.Obsolete("Deprecated in the contract; sign-in is handled by Keycloak through /api/auth.")]
    public override Task<RequestPasswordResetResponse> RequestPasswordReset(RequestPasswordResetRequest request, ServerCallContext context) => throw Unimplemented();

    [global::System.Obsolete("Deprecated in the contract; sign-in is handled by Keycloak through /api/auth.")]
    public override Task<CompletePasswordResetResponse> CompletePasswordReset(CompletePasswordResetRequest request, ServerCallContext context) => throw Unimplemented();

    [global::System.Obsolete("Deprecated in the contract; sign-in is handled by Keycloak through /api/auth.")]
    public override Task<ActivateAccountResponse> ActivateAccount(ActivateAccountRequest request, ServerCallContext context) => throw Unimplemented();

    public override async Task<LogoutResponse> Logout(LogoutRequest request, ServerCallContext context)
    {
        var caller = await auth.CallerAsync(context, Csrf.Required).ConfigureAwait(false);
        await sender.Send(new Logout(All: false), context.CancellationToken).ConfigureAwait(false);
        if (caller.Transport == TransportKind.Web)
        {
            IdentityProto.SetCookie(context, web.ClearCookie());
        }
        return new LogoutResponse();
    }

    public override async Task<LogoutAllResponse> LogoutAll(LogoutAllRequest request, ServerCallContext context)
    {
        var caller = await auth.CallerAsync(context, Csrf.Required).ConfigureAwait(false);
        var revoked = await sender.Send(new Logout(All: true), context.CancellationToken).ConfigureAwait(false);
        if (caller.Transport == TransportKind.Web)
        {
            IdentityProto.SetCookie(context, web.ClearCookie());
        }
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
            CsrfToken = caller.Transport == TransportKind.Web ? caller.Token.CsrfToken() : string.Empty,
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
}
