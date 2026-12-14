using System.Text.Json.Nodes;
using Vietstar.Identity.Features.CreateUser;
using Vietstar.Identity.Keycloak;
using Vietstar.Identity.Maintenance;
using Vietstar.Identity.Tests.Harness;
using Vietstar.Identity.Views;

namespace Vietstar.Identity.Tests;

/// <summary>
/// The cutover import (<c>vietstar-admin reconcile-keycloak --import-legacy-passwords</c>): active accounts keep the
/// password they had in the Rust release, everyone else gets the set-password email, and nothing already in Keycloak
/// is given a password.
/// </summary>
public sealed class LegacyPasswordImportTests
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    [Fact]
    public void Legacy_hashes_convert_only_when_well_formed()
    {
        var credential = LegacyPassword.ToCredential(RealmTests.StableHash)!;
        Assert.Equal(("password", false), (credential.Type, credential.Temporary));
        var data = JsonNode.Parse(credential.CredentialData)!;
        Assert.Equal(("argon2", 2), (data["algorithm"]!.GetValue<string>(), data["hashIterations"]!.GetValue<int>()));
        var parameters = data["additionalParameters"]!;
        Assert.Equal(["19456", "1", "id", "1.3", "32"], new[] { "memory", "parallelism", "type", "version", "hashLength" }
            .Select(k => parameters[k]!.AsArray().Single()!.GetValue<string>()));
        var secret = JsonNode.Parse(credential.SecretData)!;
        var phc = RealmTests.StableHash.Split('$');
        Assert.Equal(Convert.FromBase64String(phc[4] + "=="), Convert.FromBase64String(secret["salt"]!.GetValue<string>()));
        Assert.Equal(Convert.FromBase64String(phc[5] + "="), Convert.FromBase64String(secret["value"]!.GetValue<string>()));

        foreach (var malformed in new[]
        {
            null, "", "secret",
            RealmTests.StableHash.Replace("$argon2id$", "$argon2i$", StringComparison.Ordinal),
            RealmTests.StableHash.Replace("v=19", "v=16", StringComparison.Ordinal),
            RealmTests.StableHash.Replace("m=19456,t=2,p=1", "m=19456,p=1,t=2", StringComparison.Ordinal),
            RealmTests.StableHash.Replace("t=2", "t=0", StringComparison.Ordinal),
            RealmTests.StableHash + "$extra",
            RealmTests.StableHash[..RealmTests.StableHash.LastIndexOf('$', StringComparison.Ordinal)],
            "$argon2id$v=19$m=19456,t=2,p=1$c2FsdA$aGFzaA",
            RealmTests.StableHash.Replace("+", "-", StringComparison.Ordinal),
            RealmTests.StableHash + "\n",
        })
        {
            Assert.Null(LegacyPassword.ToCredential(malformed));
        }
    }

    [Fact]
    public async Task The_cutover_import_keeps_active_passwords_and_emails_everyone_else()
    {
        await using var s = await OidcScenario.StartAsync(Ct);
        foreach (var name in new[] { "chuyen.active", "chuyen.pending", "chuyen.broken" })
        {
            await s.Host.SendAsync<UserView>(new CreateUser(name, $"{name}@example.vn", name), s.Host.Admin, Ct);
        }
        // Accounts as the Rust release left them: one activated with a well-formed hash, one whose hash Keycloak
        // cannot use, one never activated.
        await s.Host.ExecuteAsync(
            "UPDATE identity_users SET status = 'active', password_hash = $1, password_changed_at = now() WHERE username = 'chuyen.active'",
            Ct, RealmTests.StableHash);
        await s.Host.ExecuteAsync(
            "UPDATE identity_users SET status = 'active', password_hash = '$argon2id$v=19$m=19456,t=2,p=1$broken', password_changed_at = now() WHERE username = 'chuyen.broken'",
            Ct);

        var report = await IdentityMaintenance.ReconcileKeycloakAsync(s.Host.Services, 50, null, Ct, importLegacyPasswords: true);
        Assert.Equal((0, 1), (report.Failed, report.LegacyPasswords));

        var active = (await s.Realm.AdminJsonAsync("users?username=chuyen.active&exact=true&briefRepresentation=false", Ct))!.AsArray().Single()!;
        Assert.Empty(active["requiredActions"]!.AsArray());
        Assert.True(active["emailVerified"]!.GetValue<bool>());
        Assert.True(await RealmTests.LoginAsync(s.Realm, "chuyen.active", RealmTests.StablePassword));
        Assert.False(await RealmTests.LoginAsync(s.Realm, "chuyen.active", RealmTests.StablePassword + "x"));

        // The others get the set-password email; the imported account gets none.
        foreach (var name in new[] { "chuyen.pending", "chuyen.broken" })
        {
            var mail = await s.Realm.Smtp.WaitForAsync(m => m.Contains($"{name}@example.vn", StringComparison.Ordinal), TimeSpan.FromSeconds(20));
            Assert.Contains("login-actions/action-token", mail, StringComparison.Ordinal);
        }
        Assert.DoesNotContain(s.Realm.Smtp.Messages, static m => m.Contains("chuyen.active@example.vn", StringComparison.Ordinal));

        // Running it again gives no account a password: everything is already in Keycloak.
        var again = await IdentityMaintenance.ReconcileKeycloakAsync(s.Host.Services, 50, null, Ct, importLegacyPasswords: true);
        Assert.Equal((0, 0), (again.Failed, again.LegacyPasswords));
        var subject = active["id"]!.GetValue<string>();
        Assert.Single((await s.Realm.AdminJsonAsync($"users/{subject}/credentials", Ct))!.AsArray());
        var pending = (await s.Realm.AdminJsonAsync("users?username=chuyen.pending&exact=true", Ct))!.AsArray().Single()!["id"]!.GetValue<string>();
        Assert.Empty((await s.Realm.AdminJsonAsync($"users/{pending}/credentials", Ct))!.AsArray());
        Assert.Equal(4L, await s.Host.ScalarAsync<long>("SELECT count(*) FROM identity_external_identities", Ct));
    }
}
