using Vietstar.Identity.Domain;
using Vietstar.Identity.Features.DeleteRole;
using Vietstar.Identity.Features.GetRole;
using Vietstar.Identity.Features.SetUserEnabled;
using Vietstar.Identity.Features.UpdateMyProfile;
using Vietstar.Identity.Features.UpdateRole;
using Vietstar.Identity.Features.UpdateUser;
using Vietstar.Identity.Tests.Harness;
using Vietstar.Identity.Views;
using Vietstar.SharedKernel;

namespace Vietstar.Identity.Tests;

/// <summary>Expected-version checks of the account and role commands, and what a successful change writes.</summary>
public sealed class VersionedChangeTests
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    [Fact]
    public async Task Account_changes_check_the_expected_version()
    {
        await using var h = await IdentityHost.StartAsync(Ct);
        var tuan = await h.UserAsync("tuan.vo", cancellationToken: Ct);
        var other = await h.UserAsync("hoa.dinh", cancellationToken: Ct);
        var before = await h.ViewAsync(tuan.Id);

        Assert.Equal(ErrorCode.ConcurrencyConflict,
            await h.FailureAsync<UserView>(new UpdateUser(tuan.Id, before.Version + 1, "tuan.vo@example.vn", "Tuan"), h.Admin, Ct));
        Assert.Equal(ErrorCode.Conflict,
            await h.FailureAsync<UserView>(new UpdateUser(tuan.Id, before.Version, "hoa.dinh@example.vn", "Tuan"), h.Admin, Ct));
        var updated = await h.SendAsync<UserView>(new UpdateUser(tuan.Id, before.Version, "tuan.vo2@example.vn", "Tuan Vo"), h.Admin, Ct);
        Assert.Equal((before.Version + 1, "tuan.vo2@example.vn", "Tuan Vo"), (updated.Version, updated.Email, updated.DisplayName));
        Assert.True(updated.UpdatedAt > before.UpdatedAt);
        Assert.Equal(updated, await h.ViewAsync(tuan.Id));
        Assert.Equal(ErrorCode.ConcurrencyConflict,
            await h.FailureAsync<UserView>(new UpdateUser(tuan.Id, before.Version, "tuan.vo3@example.vn", "Tuan"), h.Admin, Ct));

        Assert.Equal(ErrorCode.ConcurrencyConflict,
            await h.FailureAsync<UserView>(new SetUserEnabled(tuan.Id, before.Version, false), h.Admin, Ct));
        var disabled = await h.SendAsync<UserView>(new SetUserEnabled(tuan.Id, updated.Version, false), h.Admin, Ct);
        Assert.Equal((UserStatus.Disabled, updated.Version + 1), (disabled.Status, disabled.Version));
        Assert.Equal(0L, await h.ScalarAsync<long>(
            "SELECT count(*) FROM identity_sessions WHERE user_id = $1 AND revoked_at IS NULL", Ct, tuan.Id));
        Assert.Equal(UserStatus.Active, (await h.ViewAsync(other.Id)).Status);
    }

    [Fact]
    public async Task Users_rename_themselves_without_a_permission()
    {
        await using var h = await IdentityHost.StartAsync(Ct);
        var lan = await h.UserAsync("lan.ngo", cancellationToken: Ct);
        var other = await h.UserAsync("binh.ly", cancellationToken: Ct);
        var before = await h.ViewAsync(lan.Id);
        var otherBefore = await h.ViewAsync(other.Id);

        Assert.Equal(ErrorCode.InvalidInput, await h.FailureAsync<UserView>(new UpdateMyProfile(before.Version, "   "), lan, Ct));
        Assert.Equal(ErrorCode.ConcurrencyConflict, await h.FailureAsync<UserView>(new UpdateMyProfile(before.Version + 1, "Lan"), lan, Ct));
        var renamed = await h.SendAsync<UserView>(new UpdateMyProfile(before.Version, "  Ngô Thị Lan "), lan, Ct);
        Assert.Equal((before.Version + 1, "Ngô Thị Lan", before.Email, before.Username), (renamed.Version, renamed.DisplayName, renamed.Email, renamed.Username));
        Assert.Equal(renamed, await h.ViewAsync(lan.Id));
        Assert.Equal(otherBefore, await h.ViewAsync(other.Id));
        // Audited as the user's own change, and mirrored to the identity provider like an administrator's edit.
        Assert.Equal(1L, await h.ScalarAsync<long>(
            "SELECT count(*) FROM audit_records WHERE action = 'identity.user.updated' AND resource_id = $1 AND actor_id = $1", Ct, lan.Id));
        Assert.Equal(1L, await h.ScalarAsync<long>(
            "SELECT count(*) FROM outbox_events WHERE event_type = 'identity.user.updated' AND aggregate_id = $1", Ct, lan.Id));
        Assert.Equal(ErrorCode.ConcurrencyConflict, await h.FailureAsync<UserView>(new UpdateMyProfile(before.Version, "Lan"), lan, Ct));
    }

    [Fact]
    public async Task Role_changes_check_the_expected_version()
    {
        await using var h = await IdentityHost.StartAsync(Ct);
        var id = await h.RoleAsync("Editors", Permissions.UsersRead);
        var role = await h.SendAsync<RoleView>(new GetRole(id), h.Admin, Ct);
        string[] codes = [Permissions.UsersRead.Code, Permissions.AuditRead.Code];

        Assert.Equal(ErrorCode.ConcurrencyConflict,
            await h.FailureAsync<RoleView>(new UpdateRole(id, role.Version + 1, "Editors", "", codes), h.Admin, Ct));
        var updated = await h.SendAsync<RoleView>(new UpdateRole(id, role.Version, "Senior editors", "Edits", codes), h.Admin, Ct);
        Assert.Equal((role.Version + 1, "Senior editors", "Edits"), (updated.Version, updated.Name, updated.Description));
        Assert.Equal(codes.Order(StringComparer.Ordinal), updated.PermissionCodes);

        Assert.Equal(ErrorCode.ConcurrencyConflict, await h.FailureAsync<Mediator.Unit>(new DeleteRole(id, role.Version), h.Admin, Ct));
        await h.SendAsync<Mediator.Unit>(new DeleteRole(id, updated.Version), h.Admin, Ct);
        Assert.Equal(ErrorCode.NotFound, await h.FailureAsync<RoleView>(new GetRole(id), h.Admin, Ct));
        Assert.Equal(ErrorCode.NotFound, await h.FailureAsync<Mediator.Unit>(new DeleteRole(id, updated.Version + 1), h.Admin, Ct));
        Assert.True(await h.ScalarAsync<bool>(
            "SELECT deleted_at IS NOT NULL AND version = $2 FROM identity_roles WHERE id = $1", Ct, id, updated.Version + 1));
    }
}
