using Npgsql;
using Vietstar.Application;
using Vietstar.Identity.Domain;
using Vietstar.Identity.Features.AssignRole;
using Vietstar.Identity.Features.CreatePermissionGrant;
using Vietstar.Identity.Features.CreateRole;
using Vietstar.Identity.Features.DeleteRole;
using Vietstar.Identity.Features.GetRole;
using Vietstar.Identity.Features.ListRoleAssignments;
using Vietstar.Identity.Features.RemoveRoleAssignment;
using Vietstar.Identity.Features.RevokePermissionGrant;
using Vietstar.Identity.Features.RevokeUserSessions;
using Vietstar.Identity.Features.SetUserEnabled;
using Vietstar.Identity.Features.UpdateRole;
using Vietstar.Identity.Tests.Harness;
using Vietstar.Identity.Views;
using Vietstar.SharedKernel;

namespace Vietstar.Identity.Tests;

/// <summary>Ports of 213da57:crates/modules/identity/tests/postgres/delegation.rs (including last-admin protection).</summary>
public sealed class DelegationTests
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    [Fact]
    public async Task Delegation_never_exceeds_the_actors_own_authority()
    {
        await using var h = await IdentityHost.StartAsync(Ct);
        var dave = await h.UserAsync("dave.pham", cancellationToken: Ct);
        var erin = await h.UserAsync("erin.vo", cancellationToken: Ct);
        var delegator = await h.RoleAsync("Delegator",
            Permissions.UsersRead, Permissions.UsersDisable, Permissions.RolesRead, Permissions.RolesAssign, Permissions.RolesCreate, Permissions.PermissionsGrant);
        await h.AssignAsync(dave, delegator);
        var readers = await h.RoleAsync("Readers", Permissions.UsersRead);
        var auditors = await h.RoleAsync("Auditors", Permissions.AuditRead);
        var administrator = await h.AdministratorRoleAsync();
        AssignRole Assign(Guid role) => new(erin.Id, role, AccessScope.Global, null);
        await h.SendAsync<AssignmentView>(Assign(readers), dave, Ct);
        Assert.Equal(ErrorCode.PermissionDenied, await h.FailureAsync<AssignmentView>(Assign(auditors), dave, Ct));
        Assert.Equal(ErrorCode.PermissionDenied, await h.FailureAsync<AssignmentView>(Assign(administrator), dave, Ct));
        Assert.Equal(ErrorCode.PermissionDenied, await h.FailureAsync<RoleView>(new CreateRole("Escalate", "", [Permissions.AuditRead.Code]), dave, Ct));
        await h.SendAsync<RoleView>(new CreateRole("Subset", "", [Permissions.UsersRead.Code]), dave, Ct);
        CreatePermissionGrant Grant(PermissionEntry permission) => new(erin.Id, permission.Code, AccessScope.Global, null);
        Assert.Equal(ErrorCode.PermissionDenied, await h.FailureAsync<GrantView>(Grant(Permissions.SessionsRevoke), dave, Ct));
        await h.SendAsync<GrantView>(Grant(Permissions.UsersDisable), dave, Ct);
        // Dave may administer Erin, whose access is a subset of his, but not the administrator.
        var adminView = await h.ViewAsync(h.Admin.Id);
        Assert.Equal(ErrorCode.PermissionDenied, await h.FailureAsync<UserView>(new SetUserEnabled(h.Admin.Id, adminView.Version, false), dave, Ct));
        var erinView = await h.ViewAsync(erin.Id);
        await h.SendAsync<UserView>(new SetUserEnabled(erin.Id, erinView.Version, false), dave, Ct);
        // The system role cannot be edited or deleted, even by an administrator.
        var system = await h.SendAsync<RoleView>(new GetRole(administrator), h.Admin, Ct);
        Assert.Equal(ErrorCode.FailedPrecondition, await h.FailureAsync<RoleView>(new UpdateRole(administrator, system.Version, "Renamed", "", []), h.Admin, Ct));
        Assert.Equal(ErrorCode.FailedPrecondition, await h.FailureAsync<Mediator.Unit>(new DeleteRole(administrator, system.Version), h.Admin, Ct));
        // System assignments are global and permanent.
        Assert.Equal(ErrorCode.InvalidInput, await h.FailureAsync<AssignmentView>(
            new AssignRole(dave.Id, administrator, AccessScope.Global, DateTimeOffset.UtcNow.AddDays(1)), h.Admin, Ct));
    }

    [Fact]
    public async Task The_last_administrator_survives_concurrent_removal()
    {
        await using var h = await IdentityHost.StartAsync(Ct);
        var administrator = await h.AdministratorRoleAsync();
        var own = await h.SendAsync<IReadOnlyList<AssignmentView>>(new ListRoleAssignments(h.Admin.Id), h.Admin, Ct);
        Assert.Equal(ErrorCode.FailedPrecondition, await h.FailureAsync<Mediator.Unit>(new RemoveRoleAssignment(own[0].Id), h.Admin, Ct));
        var adminView = await h.ViewAsync(h.Admin.Id);
        Assert.Equal(ErrorCode.FailedPrecondition, await h.FailureAsync<UserView>(new SetUserEnabled(h.Admin.Id, adminView.Version, false), h.Admin, Ct));

        // Two administrators remove each other at the same time: one must remain.
        var frank = await h.UserAsync("frank.do", cancellationToken: Ct);
        var frankAssignment = await h.AssignAsync(frank, administrator);
        var results = await Task.WhenAll(
            Outcome(h.SendAsync<Mediator.Unit>(new RemoveRoleAssignment(frankAssignment), h.Admin, Ct)),
            Outcome(h.SendAsync<Mediator.Unit>(new RemoveRoleAssignment(own[0].Id), frank, Ct)));
        Assert.Contains(false, results);
        Assert.Equal(1L, await h.ActiveAdministratorsAsync(Ct));

        // And disabling each other concurrently. Either administrator may have won, so the survivor creates the next one.
        var survivor = results[0] ? h.Admin : frank;
        var gina = await h.UserAsync("gina.ho", survivor, Ct);
        await h.SendAsync<AssignmentView>(new AssignRole(gina.Id, administrator, AccessScope.Global, null), survivor, Ct);
        var survivorView = await h.ViewAsync(survivor.Id, survivor);
        var ginaView = await h.ViewAsync(gina.Id, survivor);
        results = await Task.WhenAll(
            Outcome(h.SendAsync<UserView>(new SetUserEnabled(gina.Id, ginaView.Version, false), survivor, Ct)),
            Outcome(h.SendAsync<UserView>(new SetUserEnabled(survivor.Id, survivorView.Version, false), gina, Ct)));
        Assert.Contains(false, results);
        Assert.Equal(1L, await h.ActiveAdministratorsAsync(Ct));
    }

    [Fact]
    public async Task Removing_access_requires_delegation_and_dominance()
    {
        await using var h = await IdentityHost.StartAsync(Ct);
        var administrator = await h.AdministratorRoleAsync();
        var frank = await h.UserAsync("frank.do", cancellationToken: Ct);
        var frankAssignment = await h.AssignAsync(frank, administrator);
        // Lena holds the whole catalog until tomorrow, and roles.assign and permissions.revoke permanently.
        var lena = await h.UserAsync("lena.ha", cancellationToken: Ct);
        var tomorrow = DateTimeOffset.UtcNow.AddDays(1);
        foreach (var permission in Permissions.All)
        {
            var permanent = permission == Permissions.RolesAssign || permission == Permissions.PermissionsRevoke;
            await h.GrantAsync(lena, permission, permanent ? null : tomorrow);
        }
        // Temporary authority cannot strip a permanent administrator.
        Assert.Equal(ErrorCode.PermissionDenied, await h.FailureAsync<Mediator.Unit>(new RemoveRoleAssignment(frankAssignment), lena, Ct));
        Assert.Equal(2L, await h.ActiveAdministratorsAsync(Ct));
        // A permanent grant needs a permanent delegator, while one that lapses before Lena's own may be revoked.
        var nam = await h.UserAsync("nam.ta", cancellationToken: Ct);
        var permanentGrant = await h.GrantAsync(nam, Permissions.UsersRead);
        Assert.Equal(ErrorCode.PermissionDenied, await h.FailureAsync<Mediator.Unit>(new RevokePermissionGrant(permanentGrant), lena, Ct));
        var mai = await h.UserAsync("mai.lam", cancellationToken: Ct);
        var brief = await h.GrantAsync(mai, Permissions.UsersRead, DateTimeOffset.UtcNow.AddHours(1));
        await h.SendAsync<Mediator.Unit>(new RevokePermissionGrant(brief), lena, Ct);
        // Delegating the removed permission is not enough without dominating the holder.
        var dave = await h.UserAsync("dave.pham", cancellationToken: Ct);
        await h.AssignAsync(dave, await h.RoleAsync("Delegator", Permissions.RolesAssign, Permissions.UsersRead));
        var erin = await h.UserAsync("erin.vo", cancellationToken: Ct);
        var readers = await h.RoleAsync("Readers", Permissions.UsersRead);
        var erinReaders = await h.AssignAsync(erin, readers);
        await h.GrantAsync(erin, Permissions.AuditRead);
        Assert.Equal(ErrorCode.PermissionDenied, await h.FailureAsync<Mediator.Unit>(new RemoveRoleAssignment(erinReaders), dave, Ct));
        var gia = await h.UserAsync("gia.ho", cancellationToken: Ct);
        var giaReaders = await h.AssignAsync(gia, readers);
        await h.SendAsync<Mediator.Unit>(new RemoveRoleAssignment(giaReaders), dave, Ct);
        // Frank may leave the Administrator role while another administrator remains.
        await h.SendAsync<Mediator.Unit>(new RemoveRoleAssignment(frankAssignment), frank, Ct);
        Assert.Equal(1L, await h.ActiveAdministratorsAsync(Ct));
    }

    [Fact]
    public async Task Dominance_checks_lock_the_targets_roles()
    {
        await using var h = await IdentityHost.StartAsync(Ct);
        var nora = await h.UserAsync("nora.vu", cancellationToken: Ct);
        var readers = await h.RoleAsync("Readers", Permissions.UsersRead);
        await h.AssignAsync(nora, readers);
        // Hold Nora's session rows so the command stops after authorizing, with every lock it took still held.
        await using var blocker = new NpgsqlConnection(h.Database.ConnectionString);
        await blocker.OpenAsync(Ct);
        await using var blocking = await blocker.BeginTransactionAsync(Ct);
        await using (var lockSessions = new NpgsqlCommand("SELECT 1 FROM identity_sessions WHERE user_id = $1 FOR UPDATE", blocker, blocking))
        {
            lockSessions.Parameters.AddWithValue(nora.Id);
            await lockSessions.ExecuteNonQueryAsync(Ct);
        }
        var command = h.SendAsync<long>(new RevokeUserSessions(nora.Id), h.Admin, Ct);
        var deadline = DateTime.UtcNow.AddSeconds(10);
        while (await h.ScalarAsync<long>("SELECT count(*) FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'", Ct) == 0)
        {
            Assert.True(DateTime.UtcNow < deadline, "the command must wait on the session rows");
            await Task.Delay(50, Ct);
        }
        // A role update needs the role FOR UPDATE, which the dominance check holds.
        var error = await Assert.ThrowsAsync<PostgresException>(() => h.ExecuteAsync("SELECT 1 FROM identity_roles WHERE id = $1 FOR UPDATE NOWAIT", Ct, readers));
        Assert.Equal("55P03", error.SqlState);
        await blocking.RollbackAsync(Ct);
        Assert.True(await command >= 1);
        await h.ExecuteAsync("SELECT 1 FROM identity_roles WHERE id = $1 FOR UPDATE NOWAIT", Ct, readers);
    }

    private static async Task<bool> Outcome(Task task)
    {
        try
        {
            await task;
            return true;
        }
        catch (VietstarException)
        {
            return false;
        }
    }
}
