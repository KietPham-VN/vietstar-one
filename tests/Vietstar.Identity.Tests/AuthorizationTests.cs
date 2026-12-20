using Vietstar.Application;
using Vietstar.Identity.Domain;
using Vietstar.Identity.Features.CreatePermissionGrant;
using Vietstar.Identity.Features.CreateRole;
using Vietstar.Identity.Features.CreateUser;
using Vietstar.Identity.Features.GetCurrentUser;
using Vietstar.Identity.Features.GetEffectivePermissions;
using Vietstar.Identity.Features.ListAuditRecords;
using Vietstar.Identity.Features.ListRoles;
using Vietstar.Identity.Features.ListUsers;
using Vietstar.Identity.Features.RemoveRoleAssignment;
using Vietstar.Identity.Features.RevokePermissionGrant;
using Vietstar.Identity.Features.UpdateUser;
using Vietstar.Identity.Tests.Harness;
using Vietstar.Identity.Views;
using Vietstar.SharedKernel;

namespace Vietstar.Identity.Tests;

/// <summary>Ports of 213da57:crates/modules/identity/tests/postgres/authorization.rs.</summary>
public sealed class AuthorizationTests
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    [Fact]
    public async Task Temporary_authority_cannot_be_made_permanent_or_self_conferred()
    {
        await using var h = await IdentityHost.StartAsync(Ct);
        var lena = await h.UserAsync("lena.ha", cancellationToken: Ct);
        var mai = await h.UserAsync("mai.lam", cancellationToken: Ct);
        var inADay = DateTimeOffset.UtcNow.AddDays(1);
        foreach (var permission in new[] { Permissions.PermissionsGrant, Permissions.UsersRead, Permissions.RolesCreate })
        {
            await h.GrantAsync(lena, permission, inADay);
        }
        CreatePermissionGrant Grant(DateTimeOffset? expires) => new(mai.Id, Permissions.UsersRead.Code, AccessScope.Global, expires);
        Assert.Equal(ErrorCode.PermissionDenied, await h.FailureAsync<GrantView>(Grant(null), lena, Ct));
        Assert.Equal(ErrorCode.PermissionDenied, await h.FailureAsync<GrantView>(Grant(inADay.AddHours(1)), lena, Ct));
        await h.SendAsync<GrantView>(Grant(inADay.AddHours(-1)), lena, Ct);
        // Roles never expire, so temporary holders cannot build one.
        Assert.Equal(ErrorCode.PermissionDenied, await h.FailureAsync<RoleView>(new CreateRole("Keepers", "", [Permissions.UsersRead.Code]), lena, Ct));
        // Nobody confers access on themselves, administrators included.
        Assert.Equal(ErrorCode.PermissionDenied,
            await h.FailureAsync<GrantView>(new CreatePermissionGrant(h.Admin.Id, Permissions.AuditRead.Code, AccessScope.Global, null), h.Admin, Ct));
        // A temporary holder does not dominate a permanent one.
        var nam = await h.UserAsync("nam.ta", cancellationToken: Ct);
        await h.GrantAsync(nam, Permissions.UsersRead);
        await h.GrantAsync(lena, Permissions.UsersUpdate);
        var namView = await h.ViewAsync(nam.Id);
        Assert.Equal(ErrorCode.PermissionDenied,
            await h.FailureAsync<UserView>(new UpdateUser(nam.Id, namView.Version, "nam.ta@example.vn", "Nam"), lena, Ct));
        // Access that lapsed can be conferred again.
        await h.ExecuteAsync("UPDATE identity_permission_grants SET expires_at = granted_at + interval '1 millisecond' WHERE user_id = $1", Ct, mai.Id);
        Assert.NotEqual(Guid.Empty, await h.GrantAsync(mai, Permissions.UsersRead));
    }

    [Fact]
    public async Task Authorization_defaults_to_deny_and_unions_live_grants()
    {
        await using var h = await IdentityHost.StartAsync(Ct);
        var carol = await h.UserAsync("carol.nguyen", cancellationToken: Ct);
        Assert.Equal(ErrorCode.PermissionDenied, await h.FailureAsync<Page<UserView>>(new ListUsers(), carol, Ct));
        Assert.Equal(ErrorCode.PermissionDenied, await h.FailureAsync<IReadOnlyList<RoleView>>(new ListRoles(), carol, Ct));
        Assert.Empty(await h.SendAsync<IReadOnlyList<EffectiveGrant>>(new GetEffectivePermissions(carol.Id), carol, Ct));
        Assert.Equal(ErrorCode.PermissionDenied, await h.FailureAsync<IReadOnlyList<EffectiveGrant>>(new GetEffectivePermissions(h.Admin.Id), carol, Ct));

        var readers = await h.RoleAsync("User readers", Permissions.UsersRead);
        var roleReaders = await h.RoleAsync("Role readers", Permissions.RolesRead);
        var first = await h.AssignAsync(carol, readers);
        await h.AssignAsync(carol, roleReaders);
        await h.SendAsync<Page<UserView>>(new ListUsers(), carol, Ct);
        await h.SendAsync<IReadOnlyList<RoleView>>(new ListRoles(), carol, Ct);
        var current = await h.SendAsync<CurrentUser>(new GetCurrentUser(), carol, Ct);
        Assert.Equal([Permissions.RolesRead, Permissions.UsersRead], current.Grants.Select(static g => g.Permission));

        var direct = await h.GrantAsync(carol, Permissions.AuditRead);
        var audit = await h.SendAsync<Page<AuditView>>(new ListAuditRecords(10), carol, Ct);
        // Newest first: the grant that let carol read the audit is its latest identity record, by the administrator.
        var granted = audit.Rows[0];
        Assert.Equal(("identity.permission.granted", "identity.permission_grant", direct, h.Admin.Id), (granted.Action, granted.ResourceType, granted.ResourceId, granted.ActorId));
        Assert.True(audit.Rows.Zip(audit.Rows.Skip(1)).All(static p => p.First.OccurredAt >= p.Second.OccurredAt));
        Assert.All(audit.Rows, static r => Assert.StartsWith("identity.", r.ResourceType, StringComparison.Ordinal));
        var forGrant = await h.SendAsync<Page<AuditView>>(new ListAuditRecords(10, ResourceId: direct), carol, Ct);
        Assert.Equal([direct], forGrant.Rows.Select(static r => r.ResourceId));
        await h.SendAsync<Mediator.Unit>(new RevokePermissionGrant(direct), h.Admin, Ct);
        // Revocation applies to the next request.
        Assert.Equal(ErrorCode.PermissionDenied, await h.FailureAsync<Page<AuditView>>(new ListAuditRecords(10), carol, Ct));
        await h.SendAsync<Mediator.Unit>(new RemoveRoleAssignment(first), h.Admin, Ct);
        Assert.Equal(ErrorCode.PermissionDenied, await h.FailureAsync<Page<UserView>>(new ListUsers(), carol, Ct));

        // Expired grants stop authorizing.
        await h.GrantAsync(carol, Permissions.UsersRead, DateTimeOffset.UtcNow.AddHours(1));
        await h.SendAsync<Page<UserView>>(new ListUsers(), carol, Ct);
        await h.ExecuteAsync("UPDATE identity_permission_grants SET expires_at = granted_at + interval '1 millisecond' WHERE user_id = $1", Ct, carol.Id);
        Assert.Equal(ErrorCode.PermissionDenied, await h.FailureAsync<Page<UserView>>(new ListUsers(), carol, Ct));
        Assert.Equal(ErrorCode.InvalidInput, await h.FailureAsync<GrantView>(
            new CreatePermissionGrant(carol.Id, Permissions.UsersRead.Code, AccessScope.Global, DateTimeOffset.UtcNow.AddHours(-1)), h.Admin, Ct));
    }

    [Fact]
    public async Task Audit_records_name_their_actor()
    {
        await using var h = await IdentityHost.StartAsync(Ct);
        var lan = await h.UserAsync("lan.vo", cancellationToken: Ct);
        var grant = await h.GrantAsync(lan, Permissions.AuditRead);

        var forGrant = await h.SendAsync<Page<AuditView>>(new ListAuditRecords(10, ResourceId: grant), lan, Ct);
        var granted = Assert.Single(forGrant.Rows);
        Assert.Equal((h.Admin.Id, "Root Admin"), (granted.ActorId, granted.ActorName));

        // The bootstrap is the system's work: no actor, so no name.
        var forAdmin = await h.SendAsync<Page<AuditView>>(new ListAuditRecords(10, ResourceId: h.Admin.Id), lan, Ct);
        var bootstrapped = Assert.Single(forAdmin.Rows, static r => r.Action == "identity.admin.bootstrapped");
        Assert.Equal((null, null), (bootstrapped.ActorId, bootstrapped.ActorName));
    }

    [Fact]
    public async Task Audit_records_name_what_they_are_about_and_are_found_by_name()
    {
        await using var h = await IdentityHost.StartAsync(Ct);
        var lan = await h.UserAsync("lan.vo", cancellationToken: Ct);
        var cashiers = await h.RoleAsync("Thu ngân", Permissions.UsersRead);
        var assignment = await h.AssignAsync(lan, cashiers);
        var grant = await h.GrantAsync(lan, Permissions.AuditRead);
        const string lanName = "lan.vo";

        async Task<AuditView> OneAsync(Guid resource) =>
            Assert.Single((await h.SendAsync<Page<AuditView>>(new ListAuditRecords(10, ResourceId: resource), lan, Ct)).Rows);

        // The receiver and what was given, read from the grant and the assignment.
        var granted = await OneAsync(grant);
        Assert.Equal((lanName, Permissions.AuditRead.Code), (granted.ResourceName, granted.ResourceDetail));
        var assigned = await OneAsync(assignment);
        Assert.Equal((lanName, "Thu ngân"), (assigned.ResourceName, assigned.ResourceDetail));
        Assert.Equal(("Thu ngân", null), ((await OneAsync(cashiers)).ResourceName, (await OneAsync(cashiers)).ResourceDetail));
        var created = Assert.Single(
            (await h.SendAsync<Page<AuditView>>(new ListAuditRecords(10, ResourceId: lan.Id), lan, Ct)).Rows, static r => r.Action == "identity.user.created");
        Assert.Equal(lanName, created.ResourceName);

        // A revoked grant keeps its row, so its records still say who had what.
        await h.SendAsync<Mediator.Unit>(new RemoveRoleAssignment(assignment), h.Admin, Ct);
        var forAssignment = await h.SendAsync<Page<AuditView>>(new ListAuditRecords(10, ResourceId: assignment), lan, Ct);
        Assert.Equal(["identity.role.unassigned", "identity.role.assigned"], forAssignment.Rows.Select(static r => r.Action));
        Assert.All(forAssignment.Rows, r => Assert.Equal((lanName, "Thu ngân"), (r.ResourceName, r.ResourceDetail)));

        // Search: part of a name, case ignored, over the actor, the resource and what was given; wildcards are literal.
        var byRole = await h.SendAsync<Page<AuditView>>(new ListAuditRecords(50, Search: " thu NGÂN "), lan, Ct);
        Assert.Equal(3, byRole.Rows.Count);
        Assert.All(byRole.Rows, static r => Assert.Contains("Thu ngân", new[] { r.ResourceName, r.ResourceDetail }));
        Assert.Empty((await h.SendAsync<Page<AuditView>>(new ListAuditRecords(50, Search: "%"), lan, Ct)).Rows);
        Assert.Equal(ErrorCode.InvalidInput, await h.FailureAsync<Page<AuditView>>(new ListAuditRecords(50, Search: new string('a', 101)), lan, Ct));

        // The built-in role is stored as "Administrator" and shown as "Quản trị viên": both find its records, a custom
        // role only by its own name.
        var administrators = await h.SendAsync<Page<AuditView>>(new ListAuditRecords(50, Search: "administrator"), lan, Ct);
        Assert.NotEmpty(administrators.Rows);
        Assert.Equal(administrators.Rows, (await h.SendAsync<Page<AuditView>>(new ListAuditRecords(50, Search: "Quản trị"), lan, Ct)).Rows);
        Assert.Empty((await h.SendAsync<Page<AuditView>>(new ListAuditRecords(50, Search: "quản trị viên cấp cao"), lan, Ct)).Rows);

        // A search pages on its own token, which no other search accepts.
        var first = await h.SendAsync<Page<AuditView>>(new ListAuditRecords(1, Search: "thu ngân"), lan, Ct);
        var rest = await h.SendAsync<Page<AuditView>>(new ListAuditRecords(50, first.NextPageToken!, Search: "thu ngân"), lan, Ct);
        Assert.Equal(byRole.Rows, [.. first.Rows, .. rest.Rows]);
        Assert.Equal(ErrorCode.InvalidInput, await h.FailureAsync<Page<AuditView>>(new ListAuditRecords(50, first.NextPageToken!, Search: "lan"), lan, Ct));
        Assert.Equal(ErrorCode.InvalidInput, await h.FailureAsync<Page<AuditView>>(new ListAuditRecords(50, first.NextPageToken!), lan, Ct));
    }

    [Fact]
    public async Task Idempotent_replay_revalidates_authorization()
    {
        await using var h = await IdentityHost.StartAsync(Ct);
        var grace = await h.UserAsync("grace.bui", cancellationToken: Ct);
        var creators = await h.RoleAsync("Creators", Permissions.UsersCreate);
        var assignment = await h.AssignAsync(grace, creators);
        static CreateUser Input(string username = "henry.ly", string? key = "create-henry-1") => new(username, "henry.ly@example.vn", "Henry", key);
        var first = await h.SendAsync<UserView>(Input(), grace, Ct);
        var replay = await h.SendAsync<UserView>(Input(), grace, Ct);
        Assert.Equal(first, replay);
        // A replay records no second provisioning event (the legacy test counted emails).
        Assert.Equal(1L, await h.ScalarAsync<long>(
            "SELECT count(*) FROM outbox_events WHERE event_type = 'identity.user.created' AND aggregate_id = $1", Ct, first.Id));
        Assert.Equal(ErrorCode.Conflict, await h.FailureAsync<UserView>(Input("henry.ly2"), grace, Ct));
        await h.SendAsync<Mediator.Unit>(new RemoveRoleAssignment(assignment), h.Admin, Ct);
        // A stored result is not returned to a caller who lost the permission.
        Assert.Equal(ErrorCode.PermissionDenied, await h.FailureAsync<UserView>(Input(), grace, Ct));
        // Without a key, a duplicate is a conflict rather than a second account.
        Assert.Equal(ErrorCode.Conflict, await h.FailureAsync<UserView>(Input(key: null), h.Admin, Ct));
    }
}
