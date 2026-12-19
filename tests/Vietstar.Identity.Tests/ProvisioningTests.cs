using System.Net;
using System.Net.Http.Headers;
using System.Text;
using System.Text.Json.Nodes;
using Microsoft.Extensions.DependencyInjection;
using Vietstar.Identity.Features.CreateUser;
using Vietstar.Identity.Features.RevokeUserSessions;
using Vietstar.Identity.Features.SetUserEnabled;
using Vietstar.Identity.Features.UpdateUser;
using Vietstar.Identity.Keycloak;
using Vietstar.Identity.Maintenance;
using Vietstar.Identity.Tests.Harness;
using Vietstar.Identity.Views;
using Vietstar.Outbox;

namespace Vietstar.Identity.Tests;

/// <summary>Provisioning through the outbox and the Keycloak Admin REST API, with the least-privileged service account.</summary>
public sealed class ProvisioningTests
{
    // S2068: the synthetic password of a user this test creates in a throwaway Keycloak realm.
#pragma warning disable S2068
    private const string Password = "Mật khẩu thử nghiệm 2026";
#pragma warning restore S2068
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    [Fact]
    public async Task Provisioning_is_idempotent_on_retry_and_sends_the_set_password_email()
    {
        await using var s = await OidcScenario.StartAsync(Ct);
        var user = await s.Host.SendAsync<UserView>(new CreateUser("oanh.ly", "oanh.ly@example.vn", "Oanh Lý"), s.Host.Admin, Ct);
        ClaimedEvent? created = null;
        await s.Host.DrainOutboxAsync(e =>
        {
            if (e.EventType == "identity.user.created" && e.AggregateId == user.Id)
            {
                created = e;
            }
            return true;
        }, Ct);
        Assert.NotNull(created);
        var subject = await s.SubjectAsync(user.Id, Ct);
        var account = (await s.Realm.AdminJsonAsync($"users/{subject}", Ct))!;
        Assert.Equal("oanh.ly", account["username"]!.GetValue<string>());
        Assert.Equal("oanh.ly@example.vn", account["email"]!.GetValue<string>());
        Assert.Equal("Oanh Lý", account["firstName"]!.GetValue<string>());
        Assert.Equal(user.Id.ToString(), account["attributes"]!["vietstar_user_id"]![0]!.GetValue<string>());
        var actions = account["requiredActions"]!.AsArray().Select(static a => a!.GetValue<string>()).ToHashSet();
        Assert.Superset(new HashSet<string> { "UPDATE_PASSWORD", "VERIFY_EMAIL" }, actions);
        // Keycloak mails the set-password and verify-email link (execute-actions-email).
        var mail = await s.Realm.Smtp.WaitForAsync(static m => m.Contains("oanh.ly@example.vn", StringComparison.Ordinal), TimeSpan.FromSeconds(20));
        Assert.Contains("login-actions/action-token", mail, StringComparison.Ordinal);

        // Redelivery after success, and after Keycloak succeeded but the link was lost, never duplicates the account.
        var consumer = s.Host.Services.GetServices<IOutboxConsumer>().Single(static c => c.Subscription.EventType == "identity.user.created");
        await s.Host.DeliverAsync(consumer, created, Ct);
        await s.Host.ExecuteAsync("DELETE FROM identity_external_identities WHERE user_id = $1", Ct, user.Id);
        await s.Host.DeliverAsync(consumer, created, Ct);
        Assert.Equal(subject, await s.SubjectAsync(user.Id, Ct));
        var matches = (await s.Realm.AdminJsonAsync($"users?q=vietstar_user_id:{user.Id}&exact=true", Ct))!.AsArray();
        Assert.Single(matches);
        Assert.Single((await s.Realm.AdminJsonAsync("users?username=oanh.ly&exact=true", Ct))!.AsArray());
    }

    [Fact]
    public async Task Concurrent_provisioning_of_one_user_converges_on_one_account()
    {
        // The worker's delivery and an operator command (bootstrap-admin, recover-admin) may provision the same new user
        // at once: both miss the lookup and create; the loser of Keycloak's 409 adopts the winner's account.
        await using var s = await OidcScenario.StartAsync(Ct);
        var user = await s.Host.SendAsync<UserView>(new CreateUser("phuong.vo", "phuong.vo@example.vn", "Phương Võ"), s.Host.Admin, Ct);
        var provisioner = s.Host.Services.GetRequiredService<KeycloakProvisioner>();
        var store = new ConnectionProvisioningStore(s.Host.Services.GetRequiredService<Npgsql.NpgsqlDataSource>());
        var subjects = await Task.WhenAll(Enumerable.Range(0, 4).Select(_ => Task.Run(() => provisioner.SyncAsync(user.Id, store, Ct), Ct)));
        Assert.Single(subjects.Distinct());
        Assert.Equal(subjects[0], await s.SubjectAsync(user.Id, Ct));
        Assert.Single((await s.Realm.AdminJsonAsync($"users?q=vietstar_user_id:{user.Id}&exact=true", Ct))!.AsArray());
    }

    [Fact]
    public async Task Provisioning_before_a_temporary_password_sends_no_email()
    {
        // bootstrap-admin and recover-admin with --password-stdin must work while mail is down: the account is created
        // (or adopted) without the set-password email, which the temporary password replaces.
        await using var s = await OidcScenario.StartAsync(Ct);
        var user = await s.Host.SendAsync<UserView>(new CreateUser("khoa.tran", "khoa.tran@example.vn", "Khoa Trần"), s.Host.Admin, Ct);
        var provisioner = s.Host.Services.GetRequiredService<KeycloakProvisioner>();
        var store = new ConnectionProvisioningStore(s.Host.Services.GetRequiredService<Npgsql.NpgsqlDataSource>());
        var subject = await provisioner.SyncAsync(user.Id, store, Ct, sendActionsEmail: false);
        Assert.Equal(subject, await s.SubjectAsync(user.Id, Ct));
        var account = (await s.Realm.AdminJsonAsync($"users/{subject}", Ct))!;
        Assert.Contains("UPDATE_PASSWORD", account["requiredActions"]!.AsArray().Select(static a => a!.GetValue<string>()));
        await Task.Delay(TimeSpan.FromSeconds(3), Ct);
        Assert.DoesNotContain(s.Realm.Smtp.Messages, static m => m.Contains("khoa.tran@example.vn", StringComparison.Ordinal));
    }

    [Fact]
    public async Task Updates_disable_enable_and_revocation_are_mirrored()
    {
        await using var s = await OidcScenario.StartAsync(Ct);
        var (userId, subject) = await s.ProvisionAsync("phuc.ngo", Password, Ct);
        using var browser = new Browser();
        using (await browser.SignInAsync(s.Host, "phuc.ngo", Password, Ct))
        {
            // Only the sign-in matters: its response is released at once.
        }
        var view = await s.Host.ViewAsync(userId);
        view = await s.Host.SendAsync<UserView>(new UpdateUser(userId, view.Version, "phuc.moi@example.vn", "Phúc Ngô"), s.Host.Admin, Ct);
        await s.Host.DrainOutboxAsync(cancellationToken: Ct);
        var account = (await s.Realm.AdminJsonAsync($"users/{subject}", Ct))!;
        Assert.Equal("phuc.moi@example.vn", account["email"]!.GetValue<string>());
        Assert.Equal("Phúc Ngô", account["firstName"]!.GetValue<string>());

        Assert.Single(await s.Realm.SessionsAsync(subject, Ct));
        await s.Host.SendAsync<long>(new RevokeUserSessions(userId), s.Host.Admin, Ct);
        await s.Host.DrainOutboxAsync(cancellationToken: Ct);
        Assert.Empty(await s.Realm.SessionsAsync(subject, Ct));

        view = await s.Host.SendAsync<UserView>(new SetUserEnabled(userId, view.Version, false), s.Host.Admin, Ct);
        await s.Host.DrainOutboxAsync(cancellationToken: Ct);
        Assert.False((await s.Realm.AdminJsonAsync($"users/{subject}", Ct))!["enabled"]!.GetValue<bool>());
        await s.Host.SendAsync<UserView>(new SetUserEnabled(userId, view.Version, true), s.Host.Admin, Ct);
        await s.Host.DrainOutboxAsync(cancellationToken: Ct);
        Assert.True((await s.Realm.AdminJsonAsync($"users/{subject}", Ct))!["enabled"]!.GetValue<bool>());
    }

    [Fact]
    public async Task Provisioner_gets_403_on_realm_admin_endpoints()
    {
        await using var s = await OidcScenario.StartAsync(Ct);
        var token = await s.Realm.ProvisionerTokenAsync(Ct);
        using var http = new HttpClient { BaseAddress = KeycloakRealm.Server };
        async Task<HttpStatusCode> CallAsync(HttpMethod method, string path, string? body = null)
        {
            using var request = new HttpRequestMessage(method, path);
            request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", token);
            if (body is not null)
            {
                request.Content = new StringContent(body, Encoding.UTF8, "application/json");
            }
            using var response = await http.SendAsync(request, Ct);
            return response.StatusCode;
        }
        var realm = $"admin/realms/{s.Realm.Name}";
        Assert.Equal(HttpStatusCode.OK, await CallAsync(HttpMethod.Get, $"{realm}/users?max=1"));
        // Any realm-management role sees Keycloak's reduced realm view (name, locales, flags), never its settings.
        using (var request = new HttpRequestMessage(HttpMethod.Get, realm))
        {
            request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", token);
            using var response = await http.SendAsync(request, Ct);
            var view = JsonNode.Parse(await response.Content.ReadAsStringAsync(Ct))!.AsObject();
            foreach (var hidden in new[] { "smtpServer", "passwordPolicy", "clients", "users", "identityProviders", "failureFactor" })
            {
                Assert.False(view.ContainsKey(hidden), hidden);
            }
        }
        Assert.Equal(HttpStatusCode.Forbidden, await CallAsync(HttpMethod.Put, realm, "{\"registrationAllowed\":true}"));
        Assert.Equal(HttpStatusCode.Forbidden, await CallAsync(HttpMethod.Get, $"{realm}/clients"));
        Assert.Equal(HttpStatusCode.Forbidden, await CallAsync(HttpMethod.Get, $"{realm}/roles"));
        Assert.Equal(HttpStatusCode.Forbidden, await CallAsync(HttpMethod.Get, $"{realm}/identity-provider/instances"));
        Assert.Equal(HttpStatusCode.Forbidden, await CallAsync(HttpMethod.Post, "admin/realms", "{\"realm\":\"escalated\",\"enabled\":true}"));
        Assert.Equal(HttpStatusCode.Forbidden, await CallAsync(HttpMethod.Get, "admin/realms/master/users"));
        // It cannot grant itself or anyone realm administration.
        var target = await s.Realm.CreateUserAsync(Json.Obj(("username", "victim"), ("enabled", true)), Ct);
        var realmManagement = (await s.Realm.AdminJsonAsync("clients?clientId=realm-management", Ct))!.AsArray().Single()!["id"]!.GetValue<string>();
        var realmAdmin = (await s.Realm.AdminJsonAsync($"clients/{realmManagement}/roles/realm-admin", Ct))!;
        var mapping = new JsonArray(Json.Obj(("id", realmAdmin["id"]!.GetValue<string>()), ("name", "realm-admin"))).ToJsonString();
        Assert.Equal(HttpStatusCode.Forbidden, await CallAsync(HttpMethod.Post, $"{realm}/users/{target}/role-mappings/clients/{realmManagement}", mapping));
    }

    [Fact]
    public async Task Reconciliation_is_bounded_and_reports_orphans()
    {
        await using var s = await OidcScenario.StartAsync(Ct);
        foreach (var name in new[] { "quan.a", "quan.b", "quan.c" })
        {
            await s.Host.SendAsync<UserView>(new CreateUser(name, $"{name}@example.vn", name), s.Host.Admin, Ct);
        }
        await s.Realm.CreateUserAsync(Json.Obj(("username", "orphan"), ("enabled", true),
            ("attributes", Json.Obj(("vietstar_user_id", new JsonArray(Guid.NewGuid().ToString()))))), Ct);
        // Four business accounts (the administrator included), two per run.
        var first = await IdentityMaintenance.ReconcileKeycloakAsync(s.Host.Services, 2, null, Ct);
        Assert.Equal((2, 2, 0), (first.Checked, first.Provisioned, first.Failed));
        Assert.NotNull(first.NextAfter);
        var second = await IdentityMaintenance.ReconcileKeycloakAsync(s.Host.Services, 2, first.NextAfter, Ct);
        Assert.Equal((2, 2, 0), (second.Checked, second.Provisioned, second.Failed));
        Assert.Equal(["orphan"], second.OrphanKeycloakUsers);
        var done = await IdentityMaintenance.ReconcileKeycloakAsync(s.Host.Services, 2, second.NextAfter, Ct);
        Assert.Equal(0, done.Checked);
        Assert.Null(done.NextAfter);
        Assert.Equal(4L, await s.Host.ScalarAsync<long>("SELECT count(*) FROM identity_external_identities", Ct));
        // Running again changes nothing in Keycloak: same links, no duplicates.
        await IdentityMaintenance.ReconcileKeycloakAsync(s.Host.Services, 10, null, Ct);
        Assert.Equal(4L, await s.Host.ScalarAsync<long>("SELECT count(*) FROM identity_external_identities", Ct));
        var accounts = (await s.Realm.AdminJsonAsync("users?max=100", Ct))!.AsArray()
            .Select(static u => u!["username"]!.GetValue<string>()).Where(static u => !u.StartsWith("service-account-", StringComparison.Ordinal)).ToList();
        Assert.Equal(5, accounts.Count);
    }

    [Fact]
    public async Task Recovery_with_a_temporary_password_from_stdin_requires_a_new_password_at_keycloak()
    {
        await using var s = await OidcScenario.StartAsync(Ct);
        using var stdin = new StringReader("Tạm thời đổi ngay 2026\n");
        var id = await IdentityMaintenance.RecoverAdminAsync(s.Host.Services, "root.admin", stdin, Ct);
        Assert.Equal(s.Host.Admin.Id, id);
        var subject = await s.SubjectAsync(id, Ct);
        var credentials = (await s.Realm.AdminJsonAsync($"users/{subject}/credentials", Ct))!.AsArray();
        Assert.Contains(credentials, static c => c!["type"]!.GetValue<string>() == "password");
        var account = (await s.Realm.AdminJsonAsync($"users/{subject}", Ct))!;
        Assert.Equal(["UPDATE_PASSWORD"], account["requiredActions"]!.AsArray().Select(static a => a!.GetValue<string>()));
        Assert.True(account["emailVerified"]!.GetValue<bool>());
        // The temporary password is accepted, but Keycloak asks for a new one before returning to the application.
        using var browser = new Browser();
        var (page, pageUrl) = await browser.FollowAsync(new Uri(s.Host.PublicUrl, "/api/auth/login"), Ct);
        Uri next;
        using (page)
        {
            next = await browser.SubmitLoginFormAsync(page, pageUrl, "root.admin", "Tạm thời đổi ngay 2026", Ct);
        }
        Assert.False(next.AbsoluteUri.StartsWith(s.Host.PublicUrl.AbsoluteUri, StringComparison.Ordinal), "returned to the application without a new password");
        var (update, _) = await browser.FollowAsync(next, Ct);
        using (update)
        {
            Assert.Contains("password-new", await update.Content.ReadAsStringAsync(Ct), StringComparison.Ordinal);
        }
        // Nothing was read from an argument: an empty stdin is refused.
        var error = await Assert.ThrowsAsync<SharedKernel.VietstarException>(() => IdentityMaintenance.RecoverAdminAsync(s.Host.Services, "root.admin", new StringReader(""), Ct));
        Assert.Equal(SharedKernel.ErrorCode.InvalidInput, error.Code);
    }
}
