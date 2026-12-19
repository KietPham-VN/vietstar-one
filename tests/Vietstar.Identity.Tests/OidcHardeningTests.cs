using System.Diagnostics;
using System.Net;
using System.Text.RegularExpressions;
using System.Web;
using Microsoft.AspNetCore.Authentication.OpenIdConnect;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using Vietstar.Identity.Sessions;
using Vietstar.Identity.Tests.Harness;
using Vietstar.Identity.Views;
using Vietstar.Server.Identity;
using Vietstar.SharedKernel;

namespace Vietstar.Identity.Tests;

/// <summary>
/// The refusals the Keycloak BFF owes beyond the happy path, against a real Keycloak: wrong passwords, other issuers,
/// audiences and nonces, stale logout tokens, and the sessions a password change must end.
/// </summary>
public sealed partial class OidcHardeningTests
{
    // S2068: the synthetic password of a user this test creates in a throwaway Keycloak realm.
#pragma warning disable S2068
    private const string Password = "Mật khẩu thử nghiệm 2026";
#pragma warning restore S2068
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    [Fact]
    public async Task A_wrong_password_never_reaches_the_callback_or_creates_a_session()
    {
        await using var s = await OidcScenario.StartAsync(Ct);
        await s.ProvisionAsync("an.wrong", Password, Ct);
        var before = await s.Host.ScalarAsync<long>("SELECT count(*) FROM identity_sessions", Ct);
        using var browser = new Browser();
        var rejected = await Assert.ThrowsAsync<LoginRejectedException>(() => browser.SignInAsync(s.Host, "an.wrong", Password + "x", Ct));
        Assert.DoesNotContain("api/auth/callback", rejected.Html, StringComparison.Ordinal);
        Assert.Null(browser.Cookie(s.Host.PublicUrl, "__Host-vietstar_session"));
        Assert.Equal(before, await s.Host.ScalarAsync<long>("SELECT count(*) FROM identity_sessions", Ct));
    }

    [Fact]
    public async Task Changing_the_password_and_signing_out_elsewhere_ends_the_other_sessions()
    {
        await using var s = await OidcScenario.StartAsync(Ct);
        var (userId, _) = await s.ProvisionAsync("binh.change", Password, Ct);
        using var here = new Browser();
        using var elsewhere = new Browser();
        using (await here.SignInAsync(s.Host, "binh.change", Password, Ct))
        using (await elsewhere.SignInAsync(s.Host, "binh.change", Password, Ct))
        {
            // Only the sign-in matters: its response is released at once.
        }
        var other = await s.SessionOfAsync(elsewhere, userId, Ct);

        // Keycloak's update-password form, reached through the application, with "sign out other devices" ticked.
        using var change = await here.GetAsync(new Uri(s.Host.PublicUrl, "/api/auth/change-password?returnUrl=/profile"), Ct);
        var (page, pageUrl) = await here.FollowAsync(change.Headers.Location!, Ct);
        string html;
        using (page)
        {
            html = await page.Content.ReadAsStringAsync(Ct);
        }
        var action = UpdatePasswordAction().Match(html);
        Assert.True(action.Success, "Keycloak's update-password form not found");
        var clock = Stopwatch.StartNew();
        using var submitted = await here.PostFormAsync(new Uri(pageUrl, WebUtility.HtmlDecode(action.Groups[1].Success ? action.Groups[1].Value : action.Groups[2].Value)), new Dictionary<string, string>
        {
            ["password-new"] = Password + " mới",
            ["password-confirm"] = Password + " mới",
            ["logout-sessions"] = "on",
        }, null, Ct);
        Assert.Equal(HttpStatusCode.Found, submitted.StatusCode);
        Assert.StartsWith(s.Host.PublicUrl.AbsoluteUri + "api/auth/callback", submitted.Headers.Location!.AbsoluteUri, StringComparison.Ordinal);
        using (var back = await here.GetAsync(submitted.Headers.Location, Ct))
        {
            Assert.Equal("/profile", back.Headers.Location!.OriginalString);
        }

        // The other browser's session ends through Keycloak's back-channel logout, not at its next refresh.
        while (await s.Host.ScalarAsync<string>("SELECT revoked_reason FROM identity_sessions WHERE id = $1", Ct, other.SessionId) is null)
        {
            Assert.True(clock.Elapsed < TimeSpan.FromSeconds(15), "the other session was not revoked");
            await Task.Delay(50, Ct);
        }
        Measurements.Record($"password change to other-session revocation: {clock.ElapsedMilliseconds} ms");
        Assert.Equal("idp_logout", await s.Host.ScalarAsync<string>("SELECT revoked_reason FROM identity_sessions WHERE id = $1", Ct, other.SessionId));
        // The new password works; the old one does not.
        using var again = new Browser();
        await Assert.ThrowsAsync<LoginRejectedException>(() => again.SignInAsync(s.Host, "binh.change", Password, Ct));
        using (var ok = await again.SignInAsync(s.Host, "binh.change", Password + " mới", Ct))
        {
            Assert.Equal("/catalog", ok.Headers.Location!.OriginalString);
        }
    }

    [Fact]
    public async Task A_nonce_from_another_sign_in_is_refused()
    {
        await using var s = await OidcScenario.StartAsync(Ct);
        await s.ProvisionAsync("chi.nonce", Password, Ct);
        using var victim = new Browser();
        var (page, pageUrl) = await victim.FollowAsync(new Uri(s.Host.PublicUrl, "/api/auth/login"), Ct);
        Uri callback;
        using (page)
        {
            callback = await victim.SubmitLoginFormAsync(page, pageUrl, "chi.nonce", Password, Ct);
        }
        // A second sign-in started elsewhere: its nonce cookie replaces the one this sign-in's ID token names.
        using var other = new Browser();
        using ((await other.FollowAsync(new Uri(s.Host.PublicUrl, "/api/auth/login"), Ct)).Response)
        {
            // Only the cookies this redirect sets matter.
        }
        var site = s.Host.PublicUrl;
        foreach (var name in victim.CookieNames(site).Where(IsNonce))
        {
            victim.SetCookie(site, name, null);
        }
        foreach (var name in other.CookieNames(site).Where(IsNonce))
        {
            victim.SetCookie(site, name, other.Cookie(site, name));
        }
        using var response = await victim.GetAsync(callback, Ct);
        Assert.Equal("/login?error=sign_in_failed", response.Headers.Location!.OriginalString);
        Assert.Null(victim.Cookie(site, "__Host-vietstar_session"));

        static bool IsNonce(string name) => name.StartsWith("vietstar_oidc_nonce.", StringComparison.Ordinal);
    }

    [Fact]
    public async Task Logout_tokens_for_another_issuer_or_audience_or_outside_their_lifetime_are_refused()
    {
        await using var s = await OidcScenario.StartAsync(Ct);
        var (userId, subject) = await s.ProvisionAsync("dung.token", Password, Ct);
        using var browser = new Browser();
        using (await browser.SignInAsync(s.Host, "dung.token", Password, Ct))
        {
            // Only the sign-in matters: its response is released at once.
        }
        var sid = (await s.Realm.SessionsAsync(subject, Ct)).Single()!["id"]!.GetValue<string>();
        await s.Realm.AdminSendAsync(HttpMethod.Delete, $"sessions/{sid}", null, Ct);
        var deadline = DateTime.UtcNow.AddSeconds(15);
        while (s.Recorder.Bodies.Count == 0)
        {
            Assert.True(DateTime.UtcNow < deadline, "no logout token arrived");
            await Task.Delay(20, Ct);
        }
        // A genuine token, signed by the realm, checked by the validator the endpoint uses with other settings.
        var token = HttpUtility.ParseQueryString(s.Recorder.Bodies[0])["logout_token"]!;
        var services = s.Host.Services;
        var oidc = services.GetRequiredService<OidcOptions>();
        BackchannelLogout Validator(OidcOptions options, IClock clock) => new(
            services.GetRequiredService<IOptionsMonitor<OpenIdConnectOptions>>(), options, services.GetRequiredService<IServiceScopeFactory>(),
            clock, NullLogger<BackchannelLogout>.Instance);
        var now = new ShiftedClock(TimeSpan.Zero);

        Assert.NotNull(await Validator(oidc, now).ValidateAsync(token, Ct));
        Assert.Null(await Validator(oidc with { Authority = new Uri(oidc.Issuer + "-other") }, now).ValidateAsync(token, Ct));
        Assert.Null(await Validator(oidc with { ClientId = "another-client" }, now).ValidateAsync(token, Ct));
        Assert.Null(await Validator(oidc, new ShiftedClock(TimeSpan.FromMinutes(6))).ValidateAsync(token, Ct));
        Assert.Null(await Validator(oidc, new ShiftedClock(TimeSpan.FromMinutes(-2))).ValidateAsync(token, Ct));
        Assert.NotNull(await s.Host.ScalarAsync<string>("SELECT revoked_reason FROM identity_sessions WHERE user_id = $1 AND revoked_reason = 'idp_logout'", Ct, userId));
    }

    [Fact]
    public async Task The_same_subject_under_another_issuer_is_a_different_person()
    {
        await using var s = await OidcScenario.StartAsync(Ct);
        // A business account linked to subject X at another issuer; the realm's own account X is not linked here.
        var account = await s.Realm.CreateUserAsync(Json.Obj(("username", "em.issuer"), ("email", "em.issuer@example.vn"), ("firstName", "Em"),
            ("enabled", true), ("emailVerified", true)), Ct);
        await s.Realm.ActivateAsync(account, Password, Ct);
        var user = await s.Host.SendAsync<UserView>(new Features.CreateUser.CreateUser("em.local", "em.local@example.vn", "Em"), s.Host.Admin, Ct);
        await s.Host.ExecuteAsync(
            "INSERT INTO identity_external_identities (issuer, subject, user_id, linked_at) VALUES ('https://other.example/realms/vietstar', $1, $2, now())",
            Ct, account, user.Id);

        using var browser = new Browser();
        using var callback = await browser.SignInAsync(s.Host, "em.issuer", Password, Ct);
        Assert.Equal("/login?error=account_unavailable", callback.Headers.Location!.OriginalString);
        Assert.Null(browser.Cookie(s.Host.PublicUrl, "__Host-vietstar_session"));
        Assert.Equal(0L, await s.Host.ScalarAsync<long>("SELECT count(*) FROM identity_sessions WHERE user_id = $1", Ct, user.Id));
    }

    [GeneratedRegex("<form\\b[^>]*\\bid=\"kc-passwd-update-form\"[^>]*\\baction=\"([^\"]+)\"|<form\\b[^>]*\\baction=\"([^\"]+)\"[^>]*\\bid=\"kc-passwd-update-form\"", RegexOptions.IgnoreCase)]
    private static partial Regex UpdatePasswordAction();

    private sealed class ShiftedClock(TimeSpan offset) : IClock
    {
        public DateTimeOffset UtcNow => DateTimeOffset.UtcNow + offset;
    }
}
