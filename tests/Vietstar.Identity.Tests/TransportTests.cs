using Grpc.Core;
using Npgsql;
using Vietstar.Application;
using Vietstar.Identity.Domain;
using SessionKind = Vietstar.Identity.Sessions.SessionKind;
using UserStatus = Vietstar.Identity.Domain.UserStatus;
using Vietstar.Identity.Tests.Harness;
using Vietstar.Identity.V1;
using Vietstar.Transport.Grpc.Identity;
using static Vietstar.Identity.Tests.Harness.GrpcClients;

namespace Vietstar.Identity.Tests;

/// <summary>
/// Ports of 213da57:crates/transport-grpc/tests/postgres/identity.rs. Sign-in now happens at Keycloak, so sessions are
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

    [Fact]
    public async Task Logout_all_revokes_every_session_of_the_caller_and_only_theirs()
    {
        await using var h = await IdentityHost.StartAsync(null, null, Ct, listen: true);
        using var grpc = new GrpcClients(h);
        var dana = await h.UserAsync("dana.tran", cancellationToken: Ct);
        var danaPhone = await h.SignInAsync(dana.Id, dana.Username, SessionKind.Native, Ct);
        var danaLaptop = await h.SignInAsync(dana.Id, dana.Username, SessionKind.Browser, Ct);
        var evan = await h.UserAsync("evan.le", cancellationToken: Ct);

        var call = new AuthService.AuthServiceClient(grpc.Web).LogoutAllAsync(new LogoutAllRequest(), grpc.Browser(dana), cancellationToken: Ct);
        Assert.Equal(3, (await call).RevokedSessions);
        Assert.Contains("Max-Age=0", (await call.ResponseHeadersAsync).GetValue("set-cookie"), StringComparison.Ordinal);
        Assert.Equal(3, await h.ScalarAsync<long>(
            "SELECT count(*) FROM identity_sessions WHERE user_id = $1 AND revoked_at IS NOT NULL AND revoked_reason = 'logout_all'", Ct, dana.Id));
        var auth = new AuthService.AuthServiceClient(grpc.Web);
        foreach (var ended in new[] { dana, danaLaptop })
        {
            Assert.Equal(StatusCode.Unauthenticated, await CodeAsync(auth.GetCurrentUserAsync(new GetCurrentUserRequest(), grpc.Browser(ended), cancellationToken: Ct)));
        }
        Assert.Equal(StatusCode.Unauthenticated, await CodeAsync(new AuthService.AuthServiceClient(grpc.Native).GetCurrentUserAsync(
            new GetCurrentUserRequest(), Bearer(danaPhone), cancellationToken: Ct)));
        // Other people's sessions are untouched.
        Assert.Equal("evan.le", (await auth.GetCurrentUserAsync(new GetCurrentUserRequest(), grpc.Browser(evan), cancellationToken: Ct)).User.Username);
        Assert.Equal("root.admin", (await auth.GetCurrentUserAsync(new GetCurrentUserRequest(), grpc.Browser(h.Admin), cancellationToken: Ct)).User.Username);
        // Over native gRPC there is no cookie to clear; the call still needs a live session.
        var native = await h.SignInAsync(evan.Id, evan.Username, SessionKind.Native, Ct);
        var nativeCall = new AuthService.AuthServiceClient(grpc.Native).LogoutAllAsync(new LogoutAllRequest(), Bearer(native), cancellationToken: Ct);
        Assert.Equal(2, (await nativeCall).RevokedSessions);
        Assert.Null((await nativeCall.ResponseHeadersAsync).GetValue("set-cookie"));
        Assert.Equal(StatusCode.Unauthenticated, await CodeAsync(new AuthService.AuthServiceClient(grpc.Native).LogoutAllAsync(new LogoutAllRequest(), Bearer(native), cancellationToken: Ct)));
        Assert.Equal(StatusCode.PermissionDenied, await CodeAsync(auth.LogoutAllAsync(new LogoutAllRequest(),
            Headers(("origin", h.Origin), ("cookie", $"__Host-vietstar_session={h.Admin.Token.Value}")), cancellationToken: Ct)));
    }

    [Fact]
    public async Task Permission_catalog_and_grants_are_listed_over_grpc_web()
    {
        await using var h = await IdentityHost.StartAsync(null, null, Ct, listen: true);
        using var grpc = new GrpcClients(h);
        var permissions = new PermissionService.PermissionServiceClient(grpc.Web);
        var catalog = await permissions.ListPermissionsAsync(new ListPermissionsRequest(), grpc.Browser(h.Admin), cancellationToken: Ct);
        Assert.Equal(Permissions.All.Select(static p => p.Code).Order(StringComparer.Ordinal), catalog.Permissions.Select(static p => p.Code));
        Assert.Equal(Permissions.AuditRead.Description, catalog.Permissions.Single(static p => p.Code == "identity.audit.read").Description);

        var fay = await h.UserAsync("fay.do", cancellationToken: Ct);
        var expires = DateTimeOffset.UtcNow.AddDays(2);
        var granted = await h.GrantAsync(fay, Permissions.UsersRead, expires);
        await h.GrantAsync(fay, Permissions.AuditRead);
        var request = new ListPermissionGrantsRequest { UserId = fay.Id.ToString() };
        var grants = (await permissions.ListPermissionGrantsAsync(request, grpc.Browser(h.Admin), cancellationToken: Ct)).Grants;
        Assert.Equal(["identity.audit.read", "identity.users.read"], grants.Select(static g => g.Code).Order(StringComparer.Ordinal));
        var usersRead = grants.Single(static g => g.Code == "identity.users.read");
        Assert.Equal((granted.ToString(), fay.Id.ToString(), ScopeKind.Global), (usersRead.Id, usersRead.UserId, usersRead.Scope.Kind));
        Assert.Equal(expires.ToUnixTimeSeconds(), usersRead.ExpiresAt.ToDateTimeOffset().ToUnixTimeSeconds());
        Assert.Null(grants.Single(static g => g.Code == "identity.audit.read").ExpiresAt);
        // Revoked grants are no longer listed.
        await permissions.RevokePermissionAsync(new RevokePermissionRequest { GrantId = granted.ToString() }, grpc.Browser(h.Admin), cancellationToken: Ct);
        Assert.Equal(["identity.audit.read"], (await permissions.ListPermissionGrantsAsync(request, grpc.Browser(h.Admin), cancellationToken: Ct)).Grants.Select(static g => g.Code));

        // Both lists need identity.permissions.read, and a malformed user id is invalid.
        Assert.Equal(StatusCode.PermissionDenied, await CodeAsync(permissions.ListPermissionsAsync(new ListPermissionsRequest(), grpc.Browser(fay), cancellationToken: Ct)));
        Assert.Equal(StatusCode.PermissionDenied, await CodeAsync(permissions.ListPermissionGrantsAsync(request, grpc.Browser(fay), cancellationToken: Ct)));
        Assert.Equal(StatusCode.InvalidArgument, await CodeAsync(permissions.ListPermissionGrantsAsync(
            new ListPermissionGrantsRequest { UserId = "not-a-uuid" }, grpc.Browser(h.Admin), cancellationToken: Ct)));
        Assert.Equal(StatusCode.Unauthenticated, await CodeAsync(permissions.ListPermissionsAsync(new ListPermissionsRequest(), Headers(("origin", h.Origin)), cancellationToken: Ct)));
    }

    /// <summary>
    /// Handlers run on the call's own cancellation token, like the HTTP endpoints. A caller that goes away before the
    /// commit rolls the command back: nothing is written, audited or queued. (The Rust release detached handlers from
    /// the call because a dropped future could abandon an in-flight COMMIT or the work after it; here COMMIT takes no
    /// token, and the work after it goes through the outbox or runs uncancelled.)
    /// </summary>
    [Fact]
    public async Task A_dropped_request_rolls_back_its_uncommitted_command()
    {
        await using var h = await IdentityHost.StartAsync(null, null, Ct, listen: true);
        using var grpc = new GrpcClients(h);
        await using var blocker = new NpgsqlConnection(h.Database.ConnectionString);
        await blocker.OpenAsync(Ct);
        await using var hold = await blocker.BeginTransactionAsync(Ct);
        await using (var exclusive = new NpgsqlCommand("LOCK TABLE identity_roles IN EXCLUSIVE MODE", blocker, hold))
        {
            await exclusive.ExecuteNonQueryAsync(Ct);
        }
        using var leave = CancellationTokenSource.CreateLinkedTokenSource(Ct);
        var call = new RoleService.RoleServiceClient(grpc.Web).CreateRoleAsync(
            new CreateRoleRequest { Name = "Abandoned", PermissionCodes = { Permissions.UsersRead.Code } }, grpc.Browser(h.Admin), cancellationToken: leave.Token);
        const string Waiting = "SELECT count(*) FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'";
        // The command is inside its transaction, waiting for the lock, when the browser navigates away.
        while (await h.ScalarAsync<long>(Waiting, Ct) == 0)
        {
            await Task.Delay(20, Ct);
        }
        await leave.CancelAsync();
        Assert.Equal(StatusCode.Cancelled, await CodeAsync(call));
        // The server cancels the waiting statement itself, before the lock is released.
        var deadline = DateTime.UtcNow.AddSeconds(15);
        while (await h.ScalarAsync<long>(Waiting, Ct) > 0 && DateTime.UtcNow < deadline)
        {
            await Task.Delay(50, Ct);
        }
        Assert.Equal(0, await h.ScalarAsync<long>(Waiting, Ct));
        await hold.CommitAsync(Ct);

        Assert.Equal(0, await h.ScalarAsync<long>("SELECT count(*) FROM identity_roles WHERE name = 'Abandoned'", Ct));
        Assert.Equal(0, await h.ScalarAsync<long>("SELECT count(*) FROM audit_records WHERE action = 'identity.role.created'", Ct));
    }

    [Fact]
    public void Scopes_round_trip_and_reject_malformed_input()
    {
        var id = Guid.CreateVersion7();
        foreach (var value in new[] { AccessScope.Global, AccessScope.Branch(id), AccessScope.Warehouse(id), Scopes.Resource("repair.work_order", id) })
        {
            Assert.Equal(value, IdentityProto.ParseScope(IdentityProto.Scope(value)));
        }
        foreach (var invalid in new Scope?[]
        {
            null,
            new Scope(),
            new Scope { Kind = ScopeKind.Global, ResourceId = id.ToString() },
            new Scope { Kind = ScopeKind.Branch, ResourceId = "not-a-uuid" },
            new Scope { Kind = (ScopeKind)99 },
            new Scope { Kind = ScopeKind.Resource, ResourceId = id.ToString(), ResourceType = "Repair" },
        })
        {
            Assert.Equal(StatusCode.InvalidArgument, Assert.Throws<RpcException>(() => IdentityProto.ParseScope(invalid)).StatusCode);
        }
    }
}
