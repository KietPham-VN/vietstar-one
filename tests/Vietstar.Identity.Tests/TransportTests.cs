using Google.Protobuf;
using Google.Protobuf.WellKnownTypes;
using Grpc.Core;
using Npgsql;
using Vietstar.Application;
using Vietstar.Identity.Domain;
using UserStatus = Vietstar.Identity.Domain.UserStatus;
using Vietstar.Identity.Tests.Harness;
using Vietstar.Identity.V1;
using Vietstar.Transport.Grpc.Identity;
using static Vietstar.Identity.Tests.Harness.GrpcClients;

namespace Vietstar.Identity.Tests;

/// <summary>
/// Ports of 213da57:crates/transport-grpc/tests/postgres/identity.rs. Sign-in now happens at Keycloak, so sessions are
/// created directly; the password RPCs were removed from the contract.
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
            // S5332: a foreign origin the server must refuse; nothing is contacted.
#pragma warning disable S5332
            Headers(("origin", "http://evil.example"), ("cookie", cookie), ("x-vietstar-csrf", csrf)),
#pragma warning restore S5332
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
        Assert.Equal(StatusCode.Unauthenticated, await CodeAsync(native.GetCurrentUserAsync(
            new GetCurrentUserRequest(), Headers(("authorization", $"Bearer {h.Admin.Token.Value}")), cancellationToken: Ct)));

        // Logout clears the cookie and ends the session.
        var logoutCall = auth.LogoutAsync(new LogoutRequest(), grpc.Browser(h.Admin), cancellationToken: Ct);
        await logoutCall;
        var setCookie = (await logoutCall.ResponseHeadersAsync).GetValue("set-cookie");
        Assert.Contains("Max-Age=0", setCookie, StringComparison.Ordinal);
        Assert.Equal(StatusCode.Unauthenticated, await CodeAsync(sessions.ListSessionsAsync(new ListSessionsRequest(), grpc.Browser(h.Admin), cancellationToken: Ct)));
    }

    [Fact]
    public async Task Native_grpc_accepts_no_session_credentials()
    {
        await using var h = await IdentityHost.StartAsync(null, null, Ct, listen: true);
        using var grpc = new GrpcClients(h);
        var auth = new AuthService.AuthServiceClient(grpc.Native);
        var cookie = $"__Host-vietstar_session={h.Admin.Token.Value}";
        // Native gRPC serves anonymous calls only: no bearer token, cookie or other header authenticates there.
        foreach (var headers in new[]
        {
            Headers(),
            Headers(("cookie", cookie)),
            Headers(("authorization", $"Bearer {h.Admin.Token.Value}")),
            Headers(("cookie", cookie), ("authorization", $"Bearer {h.Admin.Token.Value}")),
            Headers(("authorization", "Basic cm9vdDpwYXNzd29yZA==")),
        })
        {
            Assert.Equal(StatusCode.Unauthenticated, await CodeAsync(auth.GetCurrentUserAsync(new GetCurrentUserRequest(), headers, cancellationToken: Ct)));
        }
        // Bearer tokens are refused on gRPC-Web too.
        var web = new AuthService.AuthServiceClient(grpc.Web);
        Assert.Equal(StatusCode.Unauthenticated, await CodeAsync(web.GetCurrentUserAsync(
            new GetCurrentUserRequest(), Headers(("origin", h.Origin), ("authorization", $"Bearer {h.Admin.Token.Value}")), cancellationToken: Ct)));
        // A native session left by the retired Rust release is not accepted as a cookie either.
        await h.ExecuteAsync("UPDATE identity_sessions SET kind = 'native' WHERE id = $1", Ct, h.Admin.SessionId);
        Assert.Equal(StatusCode.Unauthenticated, await CodeAsync(web.GetCurrentUserAsync(new GetCurrentUserRequest(), grpc.Browser(h.Admin), cancellationToken: Ct)));
    }

    [Fact]
    public async Task Removed_credential_rpcs_are_unimplemented_and_native_sessions_are_not_in_the_contract()
    {
        await using var h = await IdentityHost.StartAsync(null, null, Ct, listen: true);
        using var grpc = new GrpcClients(h);
        Assert.Equal(["Logout", "LogoutAll", "GetCurrentUser", "UpdateMyProfile"], AuthService.Descriptor.Methods.Select(static m => m.Name));
        Assert.Equal([SessionKind.Unspecified, SessionKind.Browser], global::System.Enum.GetValues<SessionKind>());
        // An old client calling a removed method gets UNIMPLEMENTED on either transport.
        var marshaller = Marshallers.Create(static (Empty m) => m.ToByteArray(), Empty.Parser.ParseFrom);
        foreach (var channel in new[] { grpc.Web, grpc.Native })
        {
            var headers = channel == grpc.Web ? Headers(("origin", h.Origin)) : Headers();
            foreach (var name in new[] { "Login", "NativeLogin", "ChangePassword", "RequestPasswordReset", "CompletePasswordReset", "ActivateAccount" })
            {
                var method = new Method<Empty, Empty>(
                    MethodType.Unary, AuthService.Descriptor.FullName, name, marshaller, marshaller);
                var call = channel.CreateCallInvoker().AsyncUnaryCall(method, null, new CallOptions(headers, cancellationToken: Ct), new Empty());
                Assert.Equal(StatusCode.Unimplemented, await CodeAsync(call));
            }
        }
    }

    [Fact]
    public async Task The_audit_service_names_resources_and_searches_by_name()
    {
        await using var h = await IdentityHost.StartAsync(null, null, Ct, listen: true);
        using var grpc = new GrpcClients(h);
        var carol = await h.UserAsync("carol.nguyen", cancellationToken: Ct);
        var grant = await h.GrantAsync(carol, Permissions.AuditRead);
        var audit = new AuditService.AuditServiceClient(grpc.Web);

        var forGrant = await audit.ListAuditRecordsAsync(new ListAuditRecordsRequest { ResourceId = grant.ToString() }, grpc.Browser(carol), cancellationToken: Ct);
        var granted = Assert.Single(forGrant.Records);
        Assert.Equal(("carol.nguyen", Permissions.AuditRead.Code, "Root Admin"), (granted.ResourceName, granted.ResourceDetail, granted.ActorName));
        var found = await audit.ListAuditRecordsAsync(new ListAuditRecordsRequest { Search = "CAROL" }, grpc.Browser(carol), cancellationToken: Ct);
        Assert.Contains(found.Records, r => r.Id == granted.Id);
        Assert.All(found.Records, static r => Assert.Contains("carol.nguyen", new[] { r.ResourceName, r.ActorName }));
        Assert.Empty((await audit.ListAuditRecordsAsync(new ListAuditRecordsRequest { Search = "nobody by this name" }, grpc.Browser(carol), cancellationToken: Ct)).Records);
    }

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
        var danaPhone = await h.SignInAsync(dana.Id, dana.Username, Ct);
        var danaLaptop = await h.SignInAsync(dana.Id, dana.Username, Ct);
        var evan = await h.UserAsync("evan.le", cancellationToken: Ct);

        var call = new AuthService.AuthServiceClient(grpc.Web).LogoutAllAsync(new LogoutAllRequest(), grpc.Browser(dana), cancellationToken: Ct);
        Assert.Equal(3, (await call).RevokedSessions);
        Assert.Contains("Max-Age=0", (await call.ResponseHeadersAsync).GetValue("set-cookie"), StringComparison.Ordinal);
        Assert.Equal(3, await h.ScalarAsync<long>(
            "SELECT count(*) FROM identity_sessions WHERE user_id = $1 AND revoked_at IS NOT NULL AND revoked_reason = 'logout_all'", Ct, dana.Id));
        var auth = new AuthService.AuthServiceClient(grpc.Web);
        foreach (var ended in new[] { dana, danaPhone, danaLaptop })
        {
            Assert.Equal(StatusCode.Unauthenticated, await CodeAsync(auth.GetCurrentUserAsync(new GetCurrentUserRequest(), grpc.Browser(ended), cancellationToken: Ct)));
        }
        // Other people's sessions are untouched.
        Assert.Equal("evan.le", (await auth.GetCurrentUserAsync(new GetCurrentUserRequest(), grpc.Browser(evan), cancellationToken: Ct)).User.Username);
        Assert.Equal("root.admin", (await auth.GetCurrentUserAsync(new GetCurrentUserRequest(), grpc.Browser(h.Admin), cancellationToken: Ct)).User.Username);
        Assert.Equal(StatusCode.PermissionDenied, await CodeAsync(auth.LogoutAllAsync(new LogoutAllRequest(),
            Headers(("origin", h.Origin), ("cookie", $"__Host-vietstar_session={h.Admin.Token.Value}")), cancellationToken: Ct)));
    }

    [Fact]
    public async Task Users_rename_themselves_over_grpc_web()
    {
        await using var h = await IdentityHost.StartAsync(null, null, Ct, listen: true);
        using var grpc = new GrpcClients(h);
        var kim = await h.UserAsync("kim.do", cancellationToken: Ct);
        var auth = new AuthService.AuthServiceClient(grpc.Web);
        var version = (await h.ViewAsync(kim.Id)).Version;

        // A cookie without the CSRF token is refused, and nobody signed in gets UNAUTHENTICATED.
        Assert.Equal(StatusCode.PermissionDenied, await CodeAsync(auth.UpdateMyProfileAsync(
            new UpdateMyProfileRequest { ExpectedVersion = version, DisplayName = "Đỗ Kim" },
            Headers(("origin", h.Origin), ("cookie", $"__Host-vietstar_session={kim.Token.Value}")), cancellationToken: Ct)));
        Assert.Equal(StatusCode.Unauthenticated, await CodeAsync(auth.UpdateMyProfileAsync(
            new UpdateMyProfileRequest { ExpectedVersion = version, DisplayName = "Đỗ Kim" }, Headers(("origin", h.Origin)), cancellationToken: Ct)));
        var renamed = await auth.UpdateMyProfileAsync(
            new UpdateMyProfileRequest { ExpectedVersion = version, DisplayName = "Đỗ Kim" }, grpc.Browser(kim), cancellationToken: Ct);
        Assert.Equal((kim.Id.ToString(), "Đỗ Kim", version + 1), (renamed.User.Id, renamed.User.DisplayName, renamed.User.Version));
        Assert.Equal("Đỗ Kim", (await auth.GetCurrentUserAsync(new GetCurrentUserRequest(), grpc.Browser(kim), cancellationToken: Ct)).User.DisplayName);
        Assert.Equal(StatusCode.Aborted, await CodeAsync(auth.UpdateMyProfileAsync(
            new UpdateMyProfileRequest { ExpectedVersion = version, DisplayName = "Kim" }, grpc.Browser(kim), cancellationToken: Ct)));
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
