using Vietstar.Identity.Domain;
using Vietstar.Identity.Features.BootstrapAdministrator;
using Vietstar.Identity.Features.CreateRole;
using Vietstar.Identity.Features.GetCurrentUser;
using Vietstar.Identity.Features.GetRole;
using Vietstar.Identity.Features.ListUsers;
using Vietstar.Identity.Features.SyncPermissionCatalog;
using Vietstar.Identity.Maintenance;
using Vietstar.Identity.Sessions;
using Vietstar.Identity.Tests.Harness;
using Vietstar.Identity.Views;
using Vietstar.SharedKernel;
using Vietstar.Application;

namespace Vietstar.Identity.Tests;

/// <summary>Ports of 213da57:crates/modules/identity/tests/postgres/bootstrap.rs plus cleanup and the maintenance actor.</summary>
public sealed class MaintenanceTests
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    [Fact]
    public async Task Bootstrap_is_idempotent_concurrency_safe_and_recoverable()
    {
        await using var h = await IdentityHost.StartAsync(null, null, Ct, bootstrap: false);
        var invalid = await Assert.ThrowsAsync<VietstarException>(() =>
            IdentityMaintenance.BootstrapAdminAsync(h.Services, "x", "first@example.vn", "First Admin", null, Ct));
        Assert.Equal(ErrorCode.InvalidInput, invalid.Code);
        var outcomes = await Task.WhenAll(
            IdentityMaintenance.BootstrapAdminAsync(h.Services, "first.admin", "first@example.vn", "First Admin", null, Ct),
            IdentityMaintenance.BootstrapAdminAsync(h.Services, "first.admin", "first@example.vn", "First Admin", null, Ct));
        // Concurrent bootstraps must create exactly one administrator.
        Assert.Single(outcomes, static o => !o.AlreadyBootstrapped);
        var again = await IdentityMaintenance.BootstrapAdminAsync(h.Services, "other.admin", "other@example.vn", "Other", null, Ct);
        Assert.True(again.AlreadyBootstrapped);
        Assert.Equal(1L, await h.ActiveAdministratorsAsync(Ct));
        Assert.Equal(1L, await h.ScalarAsync<long>("SELECT count(*) FROM identity_users", Ct));
        Assert.Equal(1L, await h.ScalarAsync<long>("SELECT count(*) FROM audit_records WHERE action = 'identity.admin.bootstrapped'", Ct));
        // The Keycloak account follows from the outbox (set-password and verify-email link).
        Assert.Equal(1L, await h.ScalarAsync<long>("SELECT count(*) FROM outbox_events WHERE event_type = 'identity.user.created'", Ct));

        // Break-glass recovery re-enables the account and ends its sessions.
        var id = outcomes.Single(static o => !o.AlreadyBootstrapped).CreatedUserId!.Value;
        var session = await h.SignInAsync(id, "first.admin", SessionKind.Browser, Ct);
        await h.ExecuteAsync("UPDATE identity_users SET status = 'disabled'", Ct);
        Assert.Equal(id, await IdentityMaintenance.RecoverAdminAsync(h.Services, "first.admin", null, Ct));
        Assert.Equal("active", await h.ScalarAsync<string>("SELECT status FROM identity_users WHERE id = $1", Ct, id));
        Assert.Equal("password_reset", await h.ScalarAsync<string>("SELECT revoked_reason FROM identity_sessions WHERE id = $1", Ct, session.SessionId));
        Assert.Equal(1L, await h.ScalarAsync<long>("SELECT count(*) FROM audit_records WHERE action = 'identity.admin.recovered'", Ct));
        Assert.Equal(1L, await h.ScalarAsync<long>("SELECT count(*) FROM outbox_events WHERE event_type = 'identity.user.sessions_revoked'", Ct));
        var missing = await Assert.ThrowsAsync<VietstarException>(() => IdentityMaintenance.RecoverAdminAsync(h.Services, "nobody.here", null, Ct));
        Assert.Equal(ErrorCode.NotFound, missing.Code);
    }

    [Fact]
    public async Task Catalog_sync_is_idempotent_and_unknown_codes_never_authorize()
    {
        await using var h = await IdentityHost.StartAsync(Ct);
        var again = await IdentityMaintenance.SyncPermissionsAsync(h.Services, Ct);
        Assert.Equal((0L, 0L), (again.Upserted, again.Deprecated));
        Assert.Equal(21L, await h.ScalarAsync<long>("SELECT count(*) FROM identity_permissions WHERE deprecated_at IS NULL", Ct));
        var carol = await h.UserAsync("carol.nguyen", cancellationToken: Ct);
        // A code that exists only in the database, e.g. left over from an old release.
        await h.ExecuteAsync("INSERT INTO identity_permissions (code, description, created_at) VALUES ('identity.users.everything', 'legacy', now())", Ct);
        await h.ExecuteAsync("""
            INSERT INTO identity_permission_grants (id, user_id, permission_code, scope_kind, granted_at)
            VALUES ($1, $2, 'identity.users.everything', 'global', now())
            """, Ct, UuidV7.New(), carol.Id);
        Assert.Empty((await h.SendAsync<CurrentUser>(new GetCurrentUser(), carol, Ct)).Grants);
        Assert.Equal(ErrorCode.PermissionDenied, await h.FailureAsync<Page<UserView>>(new ListUsers(), carol, Ct));
        Assert.Equal(1L, (await IdentityMaintenance.SyncPermissionsAsync(h.Services, Ct)).Deprecated);

        // Deprecating a catalog code stops it authorizing at once.
        await h.GrantAsync(carol, Permissions.UsersRead);
        var readers = await h.RoleAsync("Readers", Permissions.UsersRead, Permissions.RolesRead);
        await h.SendAsync<Page<UserView>>(new ListUsers(), carol, Ct);
        await h.ExecuteAsync("UPDATE identity_permissions SET deprecated_at = now() WHERE code = 'identity.users.read'", Ct);
        Assert.Equal(ErrorCode.PermissionDenied, await h.FailureAsync<Page<UserView>>(new ListUsers(), carol, Ct));
        // When the catalog defines it again it returns without its old holders.
        Assert.Equal(1L, (await IdentityMaintenance.SyncPermissionsAsync(h.Services, Ct)).Revived);
        Assert.Equal(ErrorCode.PermissionDenied, await h.FailureAsync<Page<UserView>>(new ListUsers(), carol, Ct));
        Assert.Equal(1L, await h.ScalarAsync<long>("""
            SELECT count(*) FROM identity_permission_grants
            WHERE user_id = $1 AND permission_code = 'identity.users.read' AND revoked_at IS NOT NULL
            """, Ct, carol.Id));
        var role = await h.SendAsync<RoleView>(new GetRole(readers), h.Admin, Ct);
        Assert.Equal(["identity.roles.read"], role.PermissionCodes);
        Assert.Equal(2, role.Version);
        // Administrators hold it again, and it can be granted afresh.
        await h.SendAsync<Page<UserView>>(new ListUsers(), h.Admin, Ct);
        await h.GrantAsync(carol, Permissions.UsersRead);
        await h.SendAsync<Page<UserView>>(new ListUsers(), carol, Ct);
        Assert.Equal(0L, (await IdentityMaintenance.SyncPermissionsAsync(h.Services, Ct)).Revived);
        // Client-supplied unknown codes are rejected, never stored.
        Assert.Equal(ErrorCode.InvalidInput, await h.FailureAsync<RoleView>(new CreateRole("Wildcard", "", ["identity.*"]), h.Admin, Ct));
    }

    [Fact]
    public async Task Maintenance_commands_refuse_every_other_actor()
    {
        await using var h = await IdentityHost.StartAsync(Ct);
        // Not even an administrator may run them over the network.
        Assert.Equal(ErrorCode.PermissionDenied, await h.FailureAsync<SyncReport>(new SyncPermissionCatalog(), h.Admin, Ct));
        Assert.Equal(ErrorCode.PermissionDenied, await h.FailureAsync<BootstrapOutcome>(new BootstrapAdministrator("x.admin", "x@example.vn", "X"), h.Admin, Ct));
        var anonymous = new OperationContext(RequestId.Generate(), CorrelationId.Generate(), null, Actor.Anonymous);
        var error = await Assert.ThrowsAsync<VietstarException>(() => h.SendAsync<SyncReport>(new SyncPermissionCatalog(), anonymous, Ct));
        Assert.Equal(ErrorCode.Unauthenticated, error.Code);
    }

    [Fact]
    public async Task Cleanup_deletes_old_rows_and_revokes_sessions_without_a_provider_login()
    {
        await using var h = await IdentityHost.StartAsync(Ct);
        var carol = await h.UserAsync("carol.nguyen", cancellationToken: Ct);
        var old = await h.SignInAsync(carol.Id, carol.Username, SessionKind.Browser, Ct);
        await h.ExecuteAsync("UPDATE identity_sessions SET revoked_at = now() - interval '8 days', revoked_reason = 'logout', created_at = now() - interval '9 days', last_seen_at = now() - interval '9 days' WHERE id = $1", Ct, old.SessionId);
        await h.ExecuteAsync("INSERT INTO identity_logout_tokens (issuer, token_id, expires_at, received_at) VALUES ('https://kc.test/realms/x', 'jti-1', now() - interval '1 minute', now() - interval '6 minutes')", Ct);
        var report = await IdentityMaintenance.CleanupAsync(h.Services, 100, false, Ct);
        Assert.Equal(1L, report.Sessions);
        Assert.Equal(1L, report.LogoutTokens);
        Assert.Equal(0L, report.LegacySessionsRevoked);
        // The cutover step revokes sessions created by the retired password sign-in.
        report = await IdentityMaintenance.CleanupAsync(h.Services, 100, true, Ct);
        Assert.Equal(2L, report.LegacySessionsRevoked);
        Assert.Equal(0L, await h.ScalarAsync<long>("SELECT count(*) FROM identity_sessions WHERE revoked_at IS NULL", Ct));
    }
}
