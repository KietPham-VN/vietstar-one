using System.Text.Json.Nodes;
using Vietstar.Identity.Tests.Harness;

namespace Vietstar.Identity.Tests;

/// <summary>
/// The realm-as-code file applied to the real Keycloak: settings, brute-force mapping, and the import of legacy
/// Argon2id hashes. The golden vectors were produced by a scratch program using the legacy crates (argon2 0.5.3,
/// password-hash 0.5.0, unicode-normalization 0.1.26: NFKC, Argon2id v19, m=19456, t=2, p=1) from synthetic passwords.
/// </summary>
public sealed class RealmTests
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    // Synthetic password "Cà phê sữa đá 2026!" (NFKC-stable).
    internal const string StablePassword = "Cà phê sữa đá 2026!";
    internal const string StableHash = "$argon2id$v=19$m=19456,t=2,p=1$IveHhGq3T+m71XPeJ8p1xg$a0KY3tdYXldKrdb8JJYcP35Q84Ee6LjYJoJ2zOfxxD4";
    // Synthetic password typed with full-width letters; the legacy server hashed its NFKC form "Vietstar-mật khẩu 12".
    private const string FullWidthPassword = "Ｖietstar－mật khẩu 12";
    private const string FullWidthHash = "$argon2id$v=19$m=19456,t=2,p=1$dBXzbl5CgtpQLQbfy8CKPQ$XD9esHPM7sUwNYOFjgvUS7585Tk+a7bX462QIborWg8";

    [Fact]
    public async Task Realm_as_code_applies_the_security_settings()
    {
        await using var realm = await KeycloakRealm.CreateAsync(Ct);
        using var response = await realm.AdminAsync(HttpMethod.Get, $"admin/realms/{realm.Name}", null, Ct);
        var r = JsonNode.Parse(await response.Content.ReadAsStringAsync(Ct))!;
        Assert.False(r["registrationAllowed"]!.GetValue<bool>());
        Assert.False(r["registrationEmailAsUsername"]!.GetValue<bool>());
        Assert.Equal(["vi"], r["supportedLocales"]!.AsArray().Select(static l => l!.GetValue<string>()));
        Assert.Equal("vi", r["defaultLocale"]!.GetValue<string>());
        Assert.True(r["internationalizationEnabled"]!.GetValue<bool>());
        // The "vietstar" theme ships as a provider JAR in the Keycloak image; stock test images fall back to the default.
        Assert.Equal("vietstar", r["loginTheme"]!.GetValue<string>());
        Assert.Equal("vietstar", r["emailTheme"]!.GetValue<string>());
        Assert.True(r["bruteForceProtected"]!.GetValue<bool>());
        Assert.Equal(5, r["failureFactor"]!.GetValue<int>());
        Assert.Equal(900, r["maxDeltaTimeSeconds"]!.GetValue<int>());
        var policy = r["passwordPolicy"]!.GetValue<string>();
        foreach (var rule in new[] { "length(12)", "notUsername", "hashAlgorithm(argon2)" })
        {
            Assert.Contains(rule, policy, StringComparison.Ordinal);
        }
        var web = (await realm.AdminJsonAsync("clients?clientId=vietstar-web", Ct))!.AsArray().Single()!;
        Assert.False(web["publicClient"]!.GetValue<bool>());
        Assert.True(web["standardFlowEnabled"]!.GetValue<bool>());
        Assert.False(web["implicitFlowEnabled"]!.GetValue<bool>());
        Assert.False(web["directAccessGrantsEnabled"]!.GetValue<bool>());
        Assert.False(web["serviceAccountsEnabled"]!.GetValue<bool>());
        Assert.False(web["frontchannelLogout"]!.GetValue<bool>());
        Assert.Equal([$"http://127.0.0.1:{realm.AppPort}/api/auth/callback"], web["redirectUris"]!.AsArray().Select(static u => u!.GetValue<string>()));
        Assert.Equal("S256", web["attributes"]!["pkce.code.challenge.method"]!.GetValue<string>());
        Assert.Equal("true", web["attributes"]!["backchannel.logout.session.required"]!.GetValue<string>());
        var provisioner = (await realm.AdminJsonAsync("clients?clientId=vietstar-provisioner", Ct))!.AsArray().Single()!;
        Assert.True(provisioner["serviceAccountsEnabled"]!.GetValue<bool>());
        Assert.False(provisioner["standardFlowEnabled"]!.GetValue<bool>());
        Assert.False(provisioner["directAccessGrantsEnabled"]!.GetValue<bool>());
        var account = (await realm.AdminJsonAsync($"clients/{provisioner["id"]!.GetValue<string>()}/service-account-user", Ct))!;
        var management = (await realm.AdminJsonAsync("clients?clientId=realm-management", Ct))!.AsArray().Single()!["id"]!.GetValue<string>();
        var roles = (await realm.AdminJsonAsync($"users/{account["id"]!.GetValue<string>()}/role-mappings/clients/{management}", Ct))!.AsArray()
            .Select(static role => role!["name"]!.GetValue<string>()).Order(StringComparer.Ordinal);
        Assert.Equal(["manage-users", "query-users", "view-users"], roles);
    }

    [Fact]
    public async Task Legacy_argon2id_hashes_import_and_the_original_password_signs_in()
    {
        await using var realm = await KeycloakRealm.CreateAsync(Ct);
        var stable = await ImportAsync(realm, "argon.stable", StableHash);
        Assert.True(await LoginAsync(realm, "argon.stable", StablePassword));
        Assert.False(await LoginAsync(realm, "argon.stable", StablePassword + "x"));
        Assert.False(await LoginAsync(realm, "argon.stable", StablePassword.ToUpperInvariant()));

        // Keycloak compares the raw password: the NFKC form the legacy server hashed works, the full-width input does not.
        await ImportAsync(realm, "argon.fullwidth", FullWidthHash);
        Assert.True(await LoginAsync(realm, "argon.fullwidth", FullWidthPassword.Normalize(global::System.Text.NormalizationForm.FormKC)));
        Assert.False(await LoginAsync(realm, "argon.fullwidth", FullWidthPassword));

        // Parameters match the server's Argon2 settings, so Keycloak keeps the imported hash (no rehash on login).
        var credential = (await realm.AdminJsonAsync($"users/{stable}/credentials", Ct))!.AsArray().Single()!;
        var data = JsonNode.Parse(credential["credentialData"]!.GetValue<string>())!;
        Measurements.Record($"credential after login: {data.ToJsonString()}");
        Assert.Equal("argon2", data["algorithm"]!.GetValue<string>());
        Assert.Equal(2, data["hashIterations"]!.GetValue<int>());
        Assert.Equal("19456", data["additionalParameters"]!["memory"]![0]!.GetValue<string>());
        Assert.Equal("1", data["additionalParameters"]!["parallelism"]![0]!.GetValue<string>());
    }

    [Fact]
    public async Task Brute_force_protection_locks_after_five_failures()
    {
        await using var realm = await KeycloakRealm.CreateAsync(Ct);
        await ImportAsync(realm, "argon.locked", StableHash);
        var id = (await realm.AdminJsonAsync("users?username=argon.locked&exact=true", Ct))!.AsArray().Single()!["id"]!.GetValue<string>();
        async Task<JsonNode> StatusAsync() => (await realm.AdminJsonAsync($"attack-detection/brute-force/users/{id}", Ct))!;
        // Failures spaced beyond the quick-login window (1 s), so the failure-factor rule is what locks.
        for (var attempt = 1; attempt <= 4; attempt++)
        {
            Assert.False(await LoginAsync(realm, "argon.locked", "wrong password " + attempt));
            await Task.Delay(1200, Ct);
        }
        Assert.False((await StatusAsync())["disabled"]!.GetValue<bool>());
        Assert.False(await LoginAsync(realm, "argon.locked", "wrong password 5"));
        // Keycloak records failures asynchronously; once the lockout (30 s, doubling to 15 min) is in place even the
        // correct password is refused.
        var deadline = DateTime.UtcNow.AddSeconds(10);
        JsonNode status;
        while (!(status = await StatusAsync())["disabled"]!.GetValue<bool>())
        {
            Assert.True(DateTime.UtcNow < deadline, "no lockout after five failures");
            await Task.Delay(100, Ct);
        }
        Assert.Equal(5, status["numFailures"]!.GetValue<int>());
        Assert.False(await LoginAsync(realm, "argon.locked", StablePassword));
    }

    /// <summary>Imports a PHC string as Keycloak credential data (Admin REST), like a migration of the legacy hashes would.</summary>
    internal static async Task<string> ImportAsync(KeycloakRealm realm, string username, string phc)
    {
        // $argon2id$v=19$m=19456,t=2,p=1$<salt>$<hash>, both unpadded base64.
        var parts = phc.Split('$');
        var parameters = parts[3].Split(',').Select(static p => p.Split('=')).ToDictionary(static p => p[0], static p => p[1]);
        var credentialData = new JsonObject
        {
            ["hashIterations"] = int.Parse(parameters["t"], global::System.Globalization.CultureInfo.InvariantCulture),
            ["algorithm"] = "argon2",
            ["additionalParameters"] = new JsonObject
            {
                ["hashLength"] = new JsonArray("32"),
                ["memory"] = new JsonArray(parameters["m"]),
                ["type"] = new JsonArray("id"),
                ["version"] = new JsonArray("1.3"),
                ["parallelism"] = new JsonArray(parameters["p"]),
            },
        };
        var secretData = new JsonObject { ["value"] = Padded(parts[5]), ["salt"] = Padded(parts[4]), ["additionalParameters"] = new JsonObject() };
        var credential = Json.Obj(("type", "password"), ("credentialData", credentialData.ToJsonString()), ("secretData", secretData.ToJsonString()));
        var user = Json.Obj(("username", username), ("email", $"{username}@example.vn"), ("firstName", username), ("enabled", true), ("emailVerified", true),
            ("credentials", new JsonArray(credential)));
        return await realm.CreateUserAsync(user, Ct);
    }

    private static string Padded(string base64) => base64.PadRight(base64.Length + ((4 - (base64.Length % 4)) % 4), '=');

    /// <summary>A password sign-in at Keycloak for the web client (code flow with PKCE); true when Keycloak issues a code.</summary>
    internal static async Task<bool> LoginAsync(KeycloakRealm realm, string username, string password)
    {
        using var browser = new Browser();
        var redirect = $"http://127.0.0.1:{realm.AppPort}/api/auth/callback";
        var challenge = Convert.ToBase64String(global::System.Security.Cryptography.SHA256.HashData("a-test-code-verifier-that-is-long-enough-1234"u8))
            .TrimEnd('=').Replace('+', '-').Replace('/', '_');
        var auth = new Uri($"{realm.Issuer}/protocol/openid-connect/auth?client_id=vietstar-web&response_type=code&scope=openid&state=s&nonce=n"
            + $"&redirect_uri={Uri.EscapeDataString(redirect)}&code_challenge={challenge}&code_challenge_method=S256");
        var (page, url) = await browser.FollowAsync(auth, Ct);
        using (page)
        {
            try
            {
                var target = await browser.SubmitLoginFormAsync(page, url, username, password, Ct);
                return target.AbsoluteUri.StartsWith(redirect, StringComparison.Ordinal) && target.Query.Contains("code=", StringComparison.Ordinal);
            }
            catch (LoginRejectedException)
            {
                return false;
            }
        }
    }

    [Fact]
    public void Placeholders_are_filled_and_escaped()
    {
        var json = KeycloakRealm.Fill("{\"a\":\"${A}\",\"b\":\"${B:fallback}\",\"c\":\"${username}\"}", new Dictionary<string, string> { ["A"] = "x\"y" });
        var node = JsonNode.Parse(json)!;
        Assert.Equal("x\"y", node["a"]!.GetValue<string>());
        Assert.Equal("fallback", node["b"]!.GetValue<string>());
        Assert.Equal("${username}", node["c"]!.GetValue<string>());
    }
}
