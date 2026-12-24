using System.Globalization;
using Vietstar.Application;
using Vietstar.Identity.Domain;
using Vietstar.Identity.Features.ListAuditRecords;
using Vietstar.Identity.Features.ListUsers;
using Vietstar.Identity.Tests.Harness;
using Vietstar.Identity.Views;
using Vietstar.SharedKernel;

namespace Vietstar.Identity.Tests;

/// <summary>The orders and filters staff ask the user and audit lists for (issues #101 and #108), over more than two pages.</summary>
public sealed class ListOrderTests
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private static async Task<List<T>> PagesAsync<T>(Func<string, Task<Page<T>>> page)
    {
        var rows = new List<T>();
        var token = string.Empty;
        do
        {
            var next = await page(token);
            rows.AddRange(next.Rows);
            token = next.NextPageToken ?? string.Empty;
        }
        while (token.Length > 0);
        return rows;
    }

    [Fact]
    public async Task Users_sort_by_name_and_time_with_equal_keys_across_pages()
    {
        await using var h = await IdentityHost.StartAsync(Ct);
        string[] names = ["Đào", "Dâu", "Ấm", "An", "Zô", "An", "Êm"];
        for (var i = 0; i < names.Length; i++)
        {
            var user = await h.UserAsync($"staff.{i}", cancellationToken: Ct);
            await h.ExecuteAsync("UPDATE identity_users SET display_name = $2 WHERE id = $1", Ct, user.Id, names[i]);
        }
        await h.ExecuteAsync("UPDATE identity_users SET display_name = 'Bình', created_at = '2026-01-01T00:00:00.123456Z', updated_at = '2026-01-02T00:00:00Z' WHERE username = 'root.admin'", Ct);
        // The same creation time for all the others.
        await h.ExecuteAsync("UPDATE identity_users SET created_at = '2026-02-01T00:00:00.654321Z', updated_at = '2026-02-02T00:00:00.654321Z' WHERE username <> 'root.admin'", Ct);

        Task<List<UserView>> List(string sort, int size = 2) =>
            PagesAsync(token => h.SendAsync<Page<UserView>>(new ListUsers(size, token, Sort: sort), h.Admin, Ct));

        var ascending = await List("display_name");
        Assert.Equal(["An", "An", "Ấm", "Bình", "Dâu", "Đào", "Êm", "Zô"], ascending.Select(static u => u.DisplayName));
        Assert.Equal(ascending.Select(static u => u.Id).Reverse(), (await List("-display_name")).Select(static u => u.Id));
        foreach (var sort in new[] { "created_at", "updated_at" })
        {
            var oldest = await List(sort, 3);
            Assert.Equal(8, oldest.Select(static u => u.Id).Distinct().Count());
            Assert.Equal("Bình", oldest[0].DisplayName);
            Assert.Equal(oldest.Select(static u => u.Id).Reverse(), (await List("-" + sort, 3)).Select(static u => u.Id));
        }

        // A token belongs to its order, and only the known keys are accepted.
        var token = (await h.SendAsync<Page<UserView>>(new ListUsers(2, Sort: "display_name"), h.Admin, Ct)).NextPageToken!;
        Assert.Equal(ErrorCode.InvalidInput, await h.FailureAsync<Page<UserView>>(new ListUsers(2, token), h.Admin, Ct));
        Assert.Equal(ErrorCode.InvalidInput, await h.FailureAsync<Page<UserView>>(new ListUsers(2, token, Sort: "-display_name"), h.Admin, Ct));
        Assert.Equal(ErrorCode.InvalidInput, await h.FailureAsync<Page<UserView>>(new ListUsers(Sort: "email; --"), h.Admin, Ct));
    }

    [Fact]
    public async Task Audit_filters_combine_and_reach_beyond_the_first_page()
    {
        await using var h = await IdentityHost.StartAsync(Ct);
        var lan = await h.UserAsync("lan.vo", cancellationToken: Ct);
        await h.GrantAsync(lan, Permissions.AuditRead);
        await h.GrantAsync(lan, Permissions.UsersRead);
        for (var i = 0; i < 5; i++)
        {
            await h.UserAsync($"staff.{i}", cancellationToken: Ct);
        }

        Task<List<AuditView>> List(ListAuditRecords query) => PagesAsync(token => h.SendAsync<Page<AuditView>>(query with { PageSize = 2, PageToken = token }, lan, Ct));
        var today = BusinessDate.Of(DateTimeOffset.UtcNow);

        var created = await List(new ListAuditRecords(Action: "identity.user.created", Actor: "root", From: today.AddDays(-1), To: today));
        Assert.Equal(6, created.Count);
        Assert.All(created, r => Assert.Equal(("identity.user.created", (Guid?)h.Admin.Id), (r.Action, r.ActorId)));
        Assert.Equal(created.Select(static r => r.Id).Reverse(),
            (await List(new ListAuditRecords(Action: "identity.user.created", OldestFirst: true))).Select(static r => r.Id));
        Assert.Empty(await List(new ListAuditRecords(Action: "identity.user.created", To: today.AddDays(-2))));
        Assert.Empty(await List(new ListAuditRecords(Action: "identity.user.created", Actor: "lan")));
        Assert.All(await List(new ListAuditRecords(ResourceType: "identity.permission_grant")), static r => Assert.Equal("identity.permission_grant", r.ResourceType));

        // A keyword finds names, codes, identifiers and the actions the screen calls by it.
        Assert.Equal(6, (await List(new ListAuditRecords(Search: "user.created"))).Count);
        Assert.Contains(await List(new ListAuditRecords(Search: lan.Id.ToString())), static r => r.Action == "identity.user.created");
        Assert.Equal(6, (await List(new ListAuditRecords(Search: "tạo người dùng", SearchActions: ["identity.user.created"]))).Count);
        Assert.Empty(await List(new ListAuditRecords(Search: "tạo người dùng")));

        // The system's own records, and those of a user who is no longer found.
        var system = await List(new ListAuditRecords(ActorKind: AuditActorKind.System));
        Assert.Contains(system, static r => r.Action == "identity.admin.bootstrapped");
        Assert.All(system, static r => Assert.Null(r.ActorId));
        Assert.All(await List(new ListAuditRecords(ActorKind: AuditActorKind.User)), static r => Assert.NotNull(r.ActorName));
        Assert.Empty(await List(new ListAuditRecords(ActorKind: AuditActorKind.Unknown)));
    }

    [Fact]
    public async Task Audit_dates_are_whole_days_in_the_business_time_zone()
    {
        await using var h = await IdentityHost.StartAsync(Ct);
        var auditor = await h.UserAsync("auditor", cancellationToken: Ct);
        await h.GrantAsync(auditor, Permissions.AuditRead);
        // 23:59:59.999999 on 20 December and midnight of the 21st in Vietnam.
        foreach (var at in new[] { "2026-12-20T16:59:59.999999Z", "2026-12-20T17:00:00Z" })
        {
            await h.ExecuteAsync(
                """
                INSERT INTO audit_records (id, action, resource_type, resource_id, actor_id, request_id, correlation_id, occurred_at)
                VALUES (gen_random_uuid(), 'identity.role.updated', 'identity.role', gen_random_uuid(), $1, gen_random_uuid(), gen_random_uuid(), $2)
                """, Ct, Guid.NewGuid(), DateTimeOffset.Parse(at, CultureInfo.InvariantCulture));
        }
        async Task<DateTimeOffset> OnAsync(DateOnly day) => Assert.Single((await h.SendAsync<Page<AuditView>>(
            new ListAuditRecords(10, ActorKind: AuditActorKind.Unknown, From: day, To: day), auditor, Ct)).Rows).OccurredAt;
        Assert.Equal(16, (await OnAsync(new DateOnly(2026, 12, 20))).UtcDateTime.Hour);
        Assert.Equal(17, (await OnAsync(new DateOnly(2026, 12, 21))).UtcDateTime.Hour);

        // Both days, one record a page across midnight, and the widest period there is.
        foreach (var (from, to) in new[] { (new DateOnly(2026, 12, 20), new DateOnly(2026, 12, 21)), (BusinessDate.First, BusinessDate.Last) })
        {
            var both = await PagesAsync(token => h.SendAsync<Page<AuditView>>(
                new ListAuditRecords(1, token, ActorKind: AuditActorKind.Unknown, From: from, To: to, OldestFirst: true), auditor, Ct));
            Assert.Equal([16, 17], both.Select(static r => r.OccurredAt.UtcDateTime.Hour));
        }

        foreach (var (from, to) in new (DateOnly?, DateOnly?)[]
        {
            (new DateOnly(2026, 12, 21), new DateOnly(2026, 12, 20)), (DateOnly.MinValue, null), (null, DateOnly.MaxValue),
        })
        {
            Assert.Equal(ErrorCode.InvalidInput, await h.FailureAsync<Page<AuditView>>(new ListAuditRecords(From: from, To: to), auditor, Ct));
        }
        Assert.Equal(ErrorCode.InvalidInput, await h.FailureAsync<Page<AuditView>>(new ListAuditRecords(Action: "operations.order.created"), auditor, Ct));
        Assert.Equal(ErrorCode.InvalidInput, await h.FailureAsync<Page<AuditView>>(new ListAuditRecords(ResourceType: "operations.order"), auditor, Ct));
        Assert.Equal(ErrorCode.InvalidInput, await h.FailureAsync<Page<AuditView>>(new ListAuditRecords(Actor: new string('a', 101)), auditor, Ct));
    }
}
