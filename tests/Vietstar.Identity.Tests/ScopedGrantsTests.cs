using Microsoft.Extensions.DependencyInjection;
using Vietstar.Application;
using Vietstar.Database;
using Vietstar.Identity.Domain;
using Vietstar.Identity.Features.CreatePermissionGrant;
using Vietstar.Identity.Features.GetEffectivePermissions;
using Vietstar.Identity.Features.ListUsers;
using Vietstar.Identity.Tests.Harness;
using Vietstar.Identity.Views;
using Vietstar.SharedKernel;

namespace Vietstar.Identity.Tests;

/// <summary>
/// Port of 213da57:crates/modules/identity/tests/postgres/scoped_grants.rs. The legacy <c>push_scope_filter</c> SQL
/// builder has no .NET counterpart (no module lists branch- or warehouse-scoped rows yet), so the rows are
/// filtered with <see cref="AllowedScopes"/>, built from the grants the identity module reports.
/// </summary>
public sealed class ScopedGrantsTests
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    /// <summary>A registry that knows the branches of a fixture table (the legacy <c>FixtureBranches</c>).</summary>
    private sealed class FixtureBranches : IScopeRegistry
    {
        public async Task<bool> AcceptsAsync(DatabaseSession session, AccessScope scope, IReadOnlyCollection<string> permissions, CancellationToken cancellationToken)
        {
            switch (scope)
            {
                case AccessScope.GlobalScope:
                    return true;
                case AccessScope.BranchScope branch:
                    await using (var command = session.Sql("SELECT EXISTS (SELECT 1 FROM fixture_branch WHERE id = $1)"))
                    {
                        command.Parameters.AddWithValue(branch.Id);
                        return (bool)(await command.ExecuteScalarAsync(cancellationToken))!;
                    }
                default:
                    return false;
            }
        }
    }

    [Fact]
    public async Task Scoped_grants_filter_rows_and_counts_in_sql()
    {
        await using var h = await IdentityHost.StartAsync(null, null, Ct,
            configure: builder => builder.Services.AddSingleton<IScopeRegistry, FixtureBranches>());
        var (branchA, branchB) = (Guid.CreateVersion7(), Guid.CreateVersion7());
        await h.ExecuteAsync("CREATE TABLE fixture_branch (id uuid PRIMARY KEY)", Ct);
        await h.ExecuteAsync("INSERT INTO fixture_branch (id) VALUES ($1), ($2)", Ct, branchA, branchB);
        var records = new[] { ("a1", branchA), ("a2", branchA), ("a3", branchA), ("b1", branchB) };
        var ivan = await h.UserAsync("ivan.mai", cancellationToken: Ct);
        var jade = await h.UserAsync("jade.cao", cancellationToken: Ct);
        CreatePermissionGrant Grant(PermissionEntry permission, AccessScope scope) => new(ivan.Id, permission.Code, scope, null);
        await h.SendAsync<GrantView>(Grant(Permissions.UsersRead, AccessScope.Branch(branchA)), h.Admin, Ct);
        // A scope must name an existing resource.
        Assert.Equal(ErrorCode.InvalidInput, await h.FailureAsync<GrantView>(Grant(Permissions.UsersRead, AccessScope.Branch(Guid.CreateVersion7())), h.Admin, Ct));

        async Task<(string[] Names, int Total)> Visible(TestUser user, string? after, int limit)
        {
            var grants = await h.SendAsync<IReadOnlyList<EffectiveGrant>>(new GetEffectivePermissions(user.Id), user, Ct);
            var allowed = AllowedScopes.From(grants.Where(static g => g.Permission == Permissions.UsersRead).Select(static g => g.Scope));
            if (allowed.IsEmpty)
            {
                throw new VietstarException(ErrorCode.PermissionDenied);
            }
            var visible = records.Where(r => allowed.Permits(new ResourceScopes(Branch: r.Item2))).Select(static r => r.Item1).ToArray();
            return (visible.Where(n => after is null || string.CompareOrdinal(n, after) > 0).Order(StringComparer.Ordinal).Take(limit).ToArray(), visible.Length);
        }

        var mine = await Visible(ivan, null, 10);
        Assert.Equal(["a1", "a2", "a3"], mine.Names);
        Assert.Equal(3, mine.Total);
        // Pagination stays inside the allowed scope.
        Assert.Equal(["a3"], (await Visible(ivan, "a2", 10)).Names);
        var admin = await Visible(h.Admin, null, 10);
        Assert.Equal((4, 4), (admin.Names.Length, admin.Total));
        // An empty scope grants nothing.
        Assert.Equal(ErrorCode.PermissionDenied, (await Assert.ThrowsAsync<VietstarException>(() => Visible(jade, null, 10))).Code);
        // A branch grant does not authorize global identity administration.
        Assert.Equal(ErrorCode.PermissionDenied, await h.FailureAsync<Page<UserView>>(new ListUsers(), ivan, Ct));

        // Production (ADR 0014): the only registry is the operations module's, for branches; a branch it does not know is
        // refused, and Warehouse and Resource scopes have no registry at all. Its accepted branches are tested with the
        // module (Vietstar.Operations.Tests, BranchAccessTests).
        await using var production = await IdentityHost.StartAsync(Ct);
        var lena = await production.UserAsync("lena.ha", cancellationToken: Ct);
        Assert.Equal(["Vietstar.Operations.Branches.BranchScopeRegistry"],
            production.Services.GetServices<IScopeRegistry>().Select(static r => r.GetType().FullName));
        foreach (var scope in new[] { AccessScope.Branch(branchA), AccessScope.Warehouse(branchA), AccessScope.Resource("catalog.product", branchA) })
        {
            Assert.Equal(ErrorCode.InvalidInput, await production.FailureAsync<GrantView>(
                new CreatePermissionGrant(lena.Id, Permissions.RolesRead.Code, scope, null), production.Admin, Ct));
        }
        // Global grants are accepted without any registry, as before.
        await production.SendAsync<GrantView>(new CreatePermissionGrant(lena.Id, Permissions.RolesRead.Code, AccessScope.Global, null), production.Admin, Ct);
    }
}
