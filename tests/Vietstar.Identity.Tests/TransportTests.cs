using Grpc.Core;
using Vietstar.Identity.Domain;
using SessionKind = Vietstar.Identity.Sessions.SessionKind;
using UserStatus = Vietstar.Identity.Domain.UserStatus;
using Vietstar.Identity.Tests.Harness;
using Vietstar.Identity.V1;
using static Vietstar.Identity.Tests.Harness.GrpcClients;

namespace Vietstar.Identity.Tests;

/// <summary>
/// Ports of crates/transport-grpc/tests/postgres/identity.rs. Sign-in now happens at Keycloak, so sessions are
/// created directly; the password RPCs are deprecated and answer UNIMPLEMENTED.
/// </summary>
public sealed class TransportTests
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    [Fact]
    public async Task Browser_sessions_require_cookie_origin_and_csrf()
    {
        await using var h = await IdentityHost.StartAsync(null, null, Ct, listen: true);
        using var grpc = new GrpcClients(h);
        var auth = new AuthService.AuthServiceClient(grpc.Web);
        var cookie = $"__Host-vietstar_session={h.Admin.Token.Value}";
        var csrf = h.Admin.Token.CsrfToken();
        Assert.NotEqual(h.Admin.Token.Value, csrf);

        // The session token is usable only as a cookie, from a trusted origin.
        var current = await auth.GetCurrentUserAsync(new GetCurrentUserRequest(), Headers(("origin", h.Origin), ("cookie", cookie)), cancellationToken: Ct);
        Assert.Equal(csrf, current.CsrfToken);
        Assert.Equal("root.admin", current.User.Username);
        Assert.Equal(Permissions.All.Count, current.Permissions.Count);
        // The browser learns the session lifetime, relative to the response.
        Assert.Equal(TimeSpan.FromMinutes(30), current.Session.IdleTimeout.ToTimeSpan());
        var remaining = current.Session.AbsoluteRemaining.ToTimeSpan();
        Assert.InRange(remaining, TimeSpan.FromHours(12) - TimeSpan.FromMinutes(1), TimeSpan.FromHours(12));
        Assert.Equal(StatusCode.PermissionDenied, await CodeAsync(auth.GetCurrentUserAsync(new GetCurrentUserRequest(), Headers(("cookie", cookie)), cancellationToken: Ct)));

        var sessions = new SessionService.SessionServiceClient(grpc.Web);
        foreach (var headers in new[]
        {
            Headers(("origin", h.Origin), ("cookie", cookie)),
            Headers(("origin", h.Origin), ("cookie", cookie), ("x-vietstar-csrf", "forged")),
            Headers(("origin", "http://evil.example"), ("cookie", cookie), ("x-vietstar-csrf", csrf)),
        })
        {
            Assert.Equal(StatusCode.PermissionDenied, await CodeAsync(sessions.ListSessionsAsync(new ListSessionsRequest(), headers, cancellationToken: Ct)));
        }
        Assert.Single((await sessions.ListSessionsAsync(new ListSessionsRequest(), grpc.Browser(h.Admin), cancellationToken: Ct)).Sessions);

        // Ambiguous or misplaced credentials are rejected.
        var both = grpc.Browser(h.Admin);
        both.Add("authorization", $"Bearer {h.Admin.Token.Value}");
        Assert.Equal(StatusCode.Unauthenticated, await CodeAsync(sessions.ListSessionsAsync(new ListSessionsRequest(), both, cancellationToken: Ct)));
        var native = new AuthService.AuthServiceClient(grpc.Native);
        // A browser session cannot be replayed as a bearer token.
        Assert.Equal(StatusCode.Unauthenticated, await CodeAsync(native.GetCurrentUserAsync(new GetCurrentUserRequest(), Bearer(h.Admin), cancellationToken: Ct)));

        // Logout clears the cookie and ends the session.
        var logoutCall = auth.LogoutAsync(new LogoutRequest(), grpc.Browser(h.Admin), cancellationToken: Ct);
        await logoutCall;
        var setCookie = (await logoutCall.ResponseHeadersAsync).GetValue("set-cookie");
        Assert.Contains("Max-Age=0", setCookie, StringComparison.Ordinal);
        Assert.Equal(StatusCode.Unauthenticated, await CodeAsync(sessions.ListSessionsAsync(new ListSessionsRequest(), grpc.Browser(h.Admin), cancellationToken: Ct)));
    }

    [Fact]
    public async Task Native_sessions_accept_bearer_tokens_only()
    {
        await using var h = await IdentityHost.StartAsync(null, null, Ct, listen: true);
        using var grpc = new GrpcClients(h);
        var native = await h.SignInAsync(h.Admin.Id, "root.admin", SessionKind.Native, Ct);
        var auth = new AuthService.AuthServiceClient(grpc.Native);
        Assert.Equal(43, native.Token.Value.Length);
        var current = await auth.GetCurrentUserAsync(new GetCurrentUserRequest(), Bearer(native), cancellationToken: Ct);
        Assert.Empty(current.CsrfToken);
        Assert.NotEmpty(current.Permissions);
        var users = await new UserService.UserServiceClient(grpc.Native).ListUsersAsync(new ListUsersRequest(), Bearer(native), cancellationToken: Ct);
        Assert.Single(users.Users);
        var cookie = $"__Host-vietstar_session={native.Token.Value}";
        foreach (var headers in new[]
        {
            Headers(),
            Headers(("cookie", cookie)),
            Headers(("cookie", cookie), ("authorization", $"Bearer {native.Token.Value}")),
            Headers(("authorization", "Basic cm9vdDpwYXNzd29yZA==")),
            Headers(("authorization", "Bearer not-a-token")),
        })
        {
            Assert.Equal(StatusCode.Unauthenticated, await CodeAsync(auth.GetCurrentUserAsync(new GetCurrentUserRequest(), headers, cancellationToken: Ct)));
        }
        // Bearer tokens are refused on gRPC-Web.
        Assert.Equal(StatusCode.Unauthenticated, await CodeAsync(new AuthService.AuthServiceClient(grpc.Web).GetCurrentUserAsync(
            new GetCurrentUserRequest(), Headers(("origin", h.Origin), ("authorization", $"Bearer {native.Token.Value}")), cancellationToken: Ct)));
    }

#pragma warning disable CS0612, CS0618 // the deprecated RPCs are exactly what is tested
    [Fact]
    public async Task Credential_rpcs_are_deprecated_and_unimplemented()
    {
        await using var h = await IdentityHost.StartAsync(null, null, Ct, listen: true);
        using var grpc = new GrpcClients(h);
        foreach (var channel in new[] { grpc.Web, grpc.Native })
        {
            var auth = new AuthService.AuthServiceClient(channel);
            var headers = channel == grpc.Web ? Headers(("origin", h.Origin)) : Headers();
            Assert.Equal(StatusCode.Unimplemented, await CodeAsync(auth.LoginAsync(new LoginRequest { Identifier = "root.admin", Password = "x" }, headers, cancellationToken: Ct)));
            Assert.Equal(StatusCode.Unimplemented, await CodeAsync(auth.NativeLoginAsync(new NativeLoginRequest { Identifier = "root.admin", Password = "x" }, headers, cancellationToken: Ct)));
            Assert.Equal(StatusCode.Unimplemented, await CodeAsync(auth.ChangePasswordAsync(new ChangePasswordRequest(), headers, cancellationToken: Ct)));
            Assert.Equal(StatusCode.Unimplemented, await CodeAsync(auth.RequestPasswordResetAsync(new RequestPasswordResetRequest(), headers, cancellationToken: Ct)));
            Assert.Equal(StatusCode.Unimplemented, await CodeAsync(auth.CompletePasswordResetAsync(new CompletePasswordResetRequest(), headers, cancellationToken: Ct)));
            Assert.Equal(StatusCode.Unimplemented, await CodeAsync(auth.ActivateAccountAsync(new ActivateAccountRequest(), headers, cancellationToken: Ct)));
        }
        var descriptor = AuthService.Descriptor;
        foreach (var name in new[] { "Login", "NativeLogin", "ChangePassword", "RequestPasswordReset", "CompletePasswordReset", "ActivateAccount" })
        {
            Assert.True(descriptor.FindMethodByName(name).GetOptions().Deprecated, name);
        }
        Assert.False(descriptor.FindMethodByName("GetCurrentUser").GetOptions()?.Deprecated ?? false);
    }
#pragma warning restore CS0612, CS0618

    [Fact]
    public async Task Local_disable_or_permission_change_takes_effect_on_the_next_request()
    {
        await using var h = await IdentityHost.StartAsync(null, null, Ct, listen: true);
        using var grpc = new GrpcClients(h);
        var carol = await h.UserAsync("carol.nguyen", cancellationToken: Ct);
        var users = new UserService.UserServiceClient(grpc.Web);
        Assert.Equal(StatusCode.PermissionDenied, await CodeAsync(users.ListUsersAsync(new ListUsersRequest(), grpc.Browser(carol), cancellationToken: Ct)));
        var grant = await h.GrantAsync(carol, Permissions.UsersRead);
        Assert.Equal(2, (await users.ListUsersAsync(new ListUsersRequest(), grpc.Browser(carol), cancellationToken: Ct)).Users.Count);
        await new PermissionService.PermissionServiceClient(grpc.Web).RevokePermissionAsync(
            new RevokePermissionRequest { GrantId = grant.ToString() }, grpc.Browser(h.Admin), cancellationToken: Ct);
        Assert.Equal(StatusCode.PermissionDenied, await CodeAsync(users.ListUsersAsync(new ListUsersRequest(), grpc.Browser(carol), cancellationToken: Ct)));
        // Disabling the account ends its sessions at once.
        var view = await h.ViewAsync(carol.Id);
        await users.DisableUserAsync(new DisableUserRequest { UserId = carol.Id.ToString(), ExpectedVersion = view.Version }, grpc.Browser(h.Admin), cancellationToken: Ct);
        var auth = new AuthService.AuthServiceClient(grpc.Web);
        Assert.Equal(StatusCode.Unauthenticated, await CodeAsync(auth.GetCurrentUserAsync(new GetCurrentUserRequest(), grpc.Browser(carol), cancellationToken: Ct)));
        Assert.Equal(UserStatus.Disabled, (await h.ViewAsync(carol.Id)).Status);
    }
}
