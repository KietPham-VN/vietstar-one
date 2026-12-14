using Vietstar.Application;
using Vietstar.Identity.Domain;
using Vietstar.Identity.Features.AssignRole;
using Vietstar.Identity.Features.CreatePermissionGrant;
using Vietstar.Identity.Features.CreateRole;
using Vietstar.Identity.Features.GetUser;
using Vietstar.Identity.Features.ListRoles;
using Vietstar.Identity.Views;

namespace Vietstar.Identity.Tests.Harness;

/// <summary>The legacy harness helpers (role, assign, grant) as administrator actions.</summary>
public static class Pbac
{
    public static async Task<Guid> RoleAsync(this IdentityHost host, string name, params PermissionEntry[] permissions) =>
        (await host.SendAsync<RoleView>(new CreateRole(name, "", [.. permissions.Select(static p => p.Code)]), host.Admin)).Id;

    public static async Task<Guid> AssignAsync(this IdentityHost host, TestUser user, Guid role, TestUser? by = null) =>
        (await host.SendAsync<AssignmentView>(new AssignRole(user.Id, role, AccessScope.Global, null), by ?? host.Admin)).Id;

    public static async Task<Guid> GrantAsync(this IdentityHost host, TestUser user, PermissionEntry permission, DateTimeOffset? expiresAt = null) =>
        (await host.SendAsync<GrantView>(new CreatePermissionGrant(user.Id, permission.Code, AccessScope.Global, expiresAt), host.Admin)).Id;

    public static async Task<Guid> AdministratorRoleAsync(this IdentityHost host) =>
        (await host.SendAsync<IReadOnlyList<RoleView>>(new ListRoles(), host.Admin)).Single(static r => r.System).Id;

    public static Task<UserView> ViewAsync(this IdentityHost host, Guid user, TestUser? by = null) =>
        host.SendAsync<UserView>(new GetUser(user), by ?? host.Admin);
}
