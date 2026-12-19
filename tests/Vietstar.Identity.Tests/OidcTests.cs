using System.Diagnostics;
using System.Net;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using System.Web;
using Grpc.Core;
using Vietstar.Identity.Features.SetUserEnabled;
using Vietstar.Identity.Tests.Harness;
using Vietstar.Identity.V1;
using Vietstar.Identity.Views;
using Vietstar.Outbox;
using Vietstar.System.V1;
using static Vietstar.Identity.Tests.Harness.GrpcClients;

namespace Vietstar.Identity.Tests;

/// <summary>The Keycloak backend-for-frontend against a real Keycloak (see <see cref="Harness.KeycloakServer"/>).</summary>
public sealed partial class OidcTests
{
    // S2068: the synthetic password of a user this test creates in a throwaway Keycloak realm.
#pragma warning disable S2068
    private const string Password = "Mật khẩu thử nghiệm 2026";
#pragma warning restore S2068
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    [Fact]
    public async Task Oidc_login_creates_a_session_and_tokens_never_reach_the_browser()
    {
        await using var s = await OidcScenario.StartAsync(Ct);
        var (userId, _) = await s.ProvisionAsync("an.nguyen", Password, Ct);
        Assert.Equal("pending_activation", await s.Host.ScalarAsync<string>("SELECT status FROM identity_users WHERE id = $1", Ct, userId));
        using var browser = new Browser();
        using var callback = await browser.SignInAsync(s.Host, "an.nguyen", Password, Ct, "/catalog?tab=2");
        Assert.Equal(HttpStatusCode.Found, callback.StatusCode);
        Assert.Equal("/catalog?tab=2", callback.Headers.Location!.OriginalString);
        Assert.Equal("no-store", callback.Headers.CacheControl?.ToString());
        var cookies = callback.Headers.GetValues("Set-Cookie").ToList();
        var session = Assert.Single(cookies, static c => c.StartsWith("__Host-vietstar_session=", StringComparison.Ordinal));
        foreach (var attribute in new[] { "HttpOnly", "Secure", "SameSite=Lax", "Path=/" })
        {
            Assert.Contains(attribute, session, StringComparison.Ordinal);
        }
        Assert.DoesNotContain("Domain", session, StringComparison.OrdinalIgnoreCase);
        // No provider token in any header or body the browser receives. A JWT is header.payload.signature with both
        // JSON parts starting "eyJ"; a bare "eyJ" also occurs by chance in random base64url values.
        Assert.DoesNotContain(cookies, static c => Jwt().IsMatch(c));
        Assert.DoesNotMatch(Jwt(), await callback.Content.ReadAsStringAsync(Ct));

        // The first login activates the account; the session and its provider binding exist.
        Assert.Equal("active", await s.Host.ScalarAsync<string>("SELECT status FROM identity_users WHERE id = $1", Ct, userId));
        var user = await s.SessionOfAsync(browser, userId, Ct);
        Assert.Equal(1L, await s.Host.ScalarAsync<long>("SELECT count(*) FROM audit_records WHERE action = 'identity.login.succeeded' AND actor_id = $1", Ct, userId));
        Assert.Equal(1L, await s.Host.ScalarAsync<long>("SELECT count(*) FROM audit_records WHERE action = 'identity.user.activated'", Ct));
        var stored = await s.Host.ScalarAsync<string>("SELECT protected_tokens FROM identity_oidc_sessions WHERE session_id = $1", Ct, user.SessionId);
        Assert.False(string.IsNullOrEmpty(stored));
        Assert.DoesNotMatch(Jwt(), stored);
        Assert.NotNull(await s.Host.ScalarAsync<string>("SELECT idp_session_id FROM identity_oidc_sessions WHERE session_id = $1", Ct, user.SessionId));
        // The Data Protection key ring lives in PostgreSQL, encrypted at rest.
        var keyXml = await s.Host.ScalarAsync<string>("SELECT xml FROM identity_data_protection_keys LIMIT 1", Ct);
        Assert.Contains("vietstarEncryptedKey", keyXml, StringComparison.Ordinal);
        Assert.DoesNotContain("masterKey", keyXml, StringComparison.Ordinal);

        // The cookie authenticates gRPC-Web; without it gRPC answers UNAUTHENTICATED and never redirects.
        using var grpc = new GrpcClients(s.Host);
        var auth = new AuthService.AuthServiceClient(grpc.Web);
        var current = await auth.GetCurrentUserAsync(new GetCurrentUserRequest(), grpc.Browser(user), cancellationToken: Ct);
        Assert.Equal("an.nguyen", current.User.Username);
        Assert.Equal(user.Token.CsrfToken(), current.CsrfToken);
        Assert.Equal(StatusCode.Unauthenticated, await CodeAsync(auth.GetCurrentUserAsync(new GetCurrentUserRequest(), Headers(("origin", s.Host.Origin)), cancellationToken: Ct)));
    }

    [Fact]
    public async Task Unknown_subject_disabled_user_and_email_matches_are_refused()
    {
        await using var s = await OidcScenario.StartAsync(Ct);
        // A Keycloak account no business account is linked to.
        var stranger = await s.Realm.CreateUserAsync(Json.Obj(("username", "stranger"), ("email", "stranger@example.vn"), ("firstName", "Stranger"),
            ("enabled", true), ("emailVerified", true)), Ct);
        await s.Realm.ActivateAsync(stranger, Password, Ct);
        await AssertRefusedAsync(s, "stranger");

        // No linking by email: a business account with the same username and email but no provisioned link.
        var binh = await s.Host.SendAsync<UserView>(new Features.CreateUser.CreateUser("binh.tran", "binh.tran@example.vn", "Binh"), s.Host.Admin, Ct);
        var lookalike = await s.Realm.CreateUserAsync(Json.Obj(("username", "binh.tran"), ("email", "binh.tran@example.vn"), ("firstName", "Binh"),
            ("enabled", true), ("emailVerified", true)), Ct);
        await s.Realm.ActivateAsync(lookalike, Password, Ct);
        // Provisioning refuses to adopt the existing Keycloak account (409, dead-lettered for an operator).
        await Assert.ThrowsAsync<PermanentConsumerException>(() => s.Host.DrainOutboxAsync(e => e.AggregateId == binh.Id, Ct));
        await AssertRefusedAsync(s, "binh.tran");
        Assert.Equal(0L, await s.Host.ScalarAsync<long>("SELECT count(*) FROM identity_external_identities WHERE subject = $1", Ct, lookalike));

        // A provisioned account disabled locally (Keycloak not yet told) gets no session.
        var (userId, _) = await s.ProvisionAsync("chi.le", Password, Ct);
        var view = await s.Host.ViewAsync(userId);
        await s.Host.SendAsync<UserView>(new SetUserEnabled(userId, view.Version, false), s.Host.Admin, Ct);
        await AssertRefusedAsync(s, "chi.le");
        Assert.Equal(1L, await s.Host.ScalarAsync<long>("SELECT count(*) FROM audit_records WHERE action = 'identity.login.failed' AND resource_id = $1", Ct, userId));
    }

    private static async Task AssertRefusedAsync(OidcScenario s, string username)
    {
        using var browser = new Browser();
        using var callback = await browser.SignInAsync(s.Host, username, Password, Ct);
        Assert.Equal("/login?error=account_unavailable", callback.Headers.Location!.OriginalString);
        Assert.Null(browser.Cookie(s.Host.PublicUrl, "__Host-vietstar_session"));
    }

    [Fact]
    public async Task The_redirect_uri_is_the_public_callback_whatever_host_the_request_names()
    {
        // Behind the edge the server sees plain HTTP and the client's Host; the redirect URI Keycloak receives must still be
        // the registered public callback (Keycloak refuses any other), never one derived from the request.
        await using var s = await OidcScenario.StartAsync(Ct);
        await s.ProvisionAsync("hoa.le", Password, Ct);
        using var browser = new Browser();
        var otherHost = new UriBuilder(s.Host.PublicUrl) { Host = "localhost" }.Uri;
        var (page, pageUrl) = await browser.FollowAsync(new Uri(otherHost, "/api/auth/login"), Ct);
        using (page)
        {
            Assert.Equal(HttpStatusCode.OK, page.StatusCode);
            var callback = await browser.SubmitLoginFormAsync(page, pageUrl, "hoa.le", Password, Ct);
            Assert.StartsWith(s.Host.PublicUrl.AbsoluteUri + "api/auth/callback?", callback.AbsoluteUri, StringComparison.Ordinal);
        }
    }

    [Fact]
    public async Task Invalid_state_nonce_or_replayed_callbacks_are_rejected()
    {
        await using var s = await OidcScenario.StartAsync(Ct);
        await s.ProvisionAsync("dung.pham", Password, Ct);

        async Task<(Browser Browser, Uri Callback)> ToCallbackAsync()
        {
            var browser = new Browser();
            var (page, pageUrl) = await browser.FollowAsync(new Uri(s.Host.PublicUrl, "/api/auth/login"), Ct);
            using (page)
            {
                return (browser, await browser.SubmitLoginFormAsync(page, pageUrl, "dung.pham", Password, Ct));
            }
        }

        // Tampered state.
        var (first, callback) = await ToCallbackAsync();
        using (first)
        {
            var query = HttpUtility.ParseQueryString(callback.Query);
            query["state"] = query["state"] + "x";
            using var response = await first.GetAsync(new UriBuilder(callback) { Query = query.ToString() }.Uri, Ct);
            Assert.Equal("/login?error=sign_in_failed", response.Headers.Location!.OriginalString);
            Assert.Null(first.Cookie(s.Host.PublicUrl, "__Host-vietstar_session"));
        }
        // Missing nonce cookie (the ID token's nonce cannot be matched).
        var (second, callback2) = await ToCallbackAsync();
        using (second)
        {
            var nonce = s.Host.PublicUrl;
            foreach (var name in second.CookieNames(nonce).Where(static n => n.StartsWith("vietstar_oidc_nonce.", StringComparison.Ordinal)))
            {
                second.SetCookie(nonce, name, null);
            }
            using var response = await second.GetAsync(callback2, Ct);
            Assert.Equal("/login?error=sign_in_failed", response.Headers.Location!.OriginalString);
            Assert.Null(second.Cookie(s.Host.PublicUrl, "__Host-vietstar_session"));
        }
        // Missing correlation cookie, then a replayed callback after a successful one.
        var (third, callback3) = await ToCallbackAsync();
        using (third)
        {
            using var other = new Browser();
            using (var stolen = await other.GetAsync(callback3, Ct))
            {
                Assert.Equal("/login?error=sign_in_failed", stolen.Headers.Location!.OriginalString);
            }
            using (var ok = await third.GetAsync(callback3, Ct))
            {
                Assert.Equal("/dashboard", ok.Headers.Location!.OriginalString);
            }
            using var replay = await third.GetAsync(callback3, Ct);
            Assert.Equal("/login?error=sign_in_failed", replay.Headers.Location!.OriginalString);
        }
        // The administrator's session and the one successful sign-in.
        Assert.Equal(2L, await s.Host.ScalarAsync<long>("SELECT count(*) FROM identity_sessions", Ct));
    }

    [Fact]
    public async Task Returning_to_an_open_redirect_target_lands_on_the_dashboard()
    {
        await using var s = await OidcScenario.StartAsync(Ct);
        await s.ProvisionAsync("em.vo", Password, Ct);
        foreach (var target in new[] { "https://evil.example/", "//evil.example", "/\\evil.example", "/login" })
        {
            using var browser = new Browser();
            using var callback = await browser.SignInAsync(s.Host, "em.vo", Password, Ct, target);
            Assert.Equal("/dashboard", callback.Headers.Location!.OriginalString);
        }
    }

    [Fact]
    public async Task Backchannel_logout_revokes_and_a_replayed_logout_token_is_rejected()
    {
        await using var s = await OidcScenario.StartAsync(Ct);
        var (userId, subject) = await s.ProvisionAsync("giang.ho", Password, Ct);
        using var browser = new Browser();
        using (await browser.SignInAsync(s.Host, "giang.ho", Password, Ct))
        {
            // Only the sign-in matters: its response is released at once.
        }
        var user = await s.SessionOfAsync(browser, userId, Ct);
        var sid = (await s.Realm.SessionsAsync(subject, Ct)).Single()!["id"]!.GetValue<string>();

        // An administrator ends the user's Keycloak session; Keycloak calls our back-channel logout endpoint.
        var clock = Stopwatch.StartNew();
        await s.Realm.AdminSendAsync(HttpMethod.Delete, $"sessions/{sid}", null, Ct);
        while (await s.Host.ScalarAsync<string>("SELECT revoked_reason FROM identity_sessions WHERE id = $1", Ct, user.SessionId) is null)
        {
            Assert.True(clock.Elapsed < TimeSpan.FromSeconds(15), "back-channel logout did not arrive");
            await Task.Delay(20, Ct);
        }
        clock.Stop();
        Measurements.Record($"back-channel revocation latency: {clock.ElapsedMilliseconds} ms");
        Assert.Equal("idp_logout", await s.Host.ScalarAsync<string>("SELECT revoked_reason FROM identity_sessions WHERE id = $1", Ct, user.SessionId));
        using var grpc = new GrpcClients(s.Host);
        Assert.Equal(StatusCode.Unauthenticated, await CodeAsync(new AuthService.AuthServiceClient(grpc.Web)
            .GetCurrentUserAsync(new GetCurrentUserRequest(), grpc.Browser(user), cancellationToken: Ct)));
        Assert.Equal(1L, await s.Host.ScalarAsync<long>("SELECT count(*) FROM audit_records WHERE action = 'identity.session.revoked' AND resource_id = $1", Ct, user.SessionId));

        // Replaying the very same logout token is refused.
        var body = Assert.Single(s.Recorder.Bodies);
        using var http = new HttpClient();
        using var replay = await http.PostAsync(new Uri(s.Host.PublicUrl, "/api/auth/backchannel-logout"),
            new StringContent(body, global::System.Text.Encoding.UTF8, "application/x-www-form-urlencoded"), Ct);
        Assert.Equal(HttpStatusCode.BadRequest, replay.StatusCode);
        Assert.Equal("no-store", replay.Headers.CacheControl?.ToString());

        // Forged, malformed or missing tokens are refused.
        var token = HttpUtility.ParseQueryString(body)["logout_token"]!;
        var parts = token.Split('.');
        var forged = parts[0] + "." + parts[1] + "." + parts[2][..^4] + "AAAA";
        foreach (var content in new HttpContent[]
        {
            new FormUrlEncodedContent(new Dictionary<string, string> { ["logout_token"] = forged }),
            new FormUrlEncodedContent(new Dictionary<string, string> { ["logout_token"] = "not-a-jwt" }),
            new FormUrlEncodedContent(new Dictionary<string, string>()),
            new StringContent(token),
        })
        {
            using var response = await http.PostAsync(new Uri(s.Host.PublicUrl, "/api/auth/backchannel-logout"), content, Ct);
            Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        }
    }

    [Fact]
    public async Task Admin_logout_at_keycloak_ends_every_bound_session()
    {
        await using var s = await OidcScenario.StartAsync(Ct);
        var (userId, subject) = await s.ProvisionAsync("hai.do", Password, Ct);
        using var one = new Browser();
        using var two = new Browser();
        using (await one.SignInAsync(s.Host, "hai.do", Password, Ct))
        using (await two.SignInAsync(s.Host, "hai.do", Password, Ct))
        {
            // Only the sign-in matters: its response is released at once.
        }
        await s.Realm.AdminSendAsync(HttpMethod.Post, $"users/{subject}/logout", null, Ct);
        var deadline = DateTime.UtcNow.AddSeconds(15);
        while (await s.Host.ScalarAsync<long>("SELECT count(*) FROM identity_sessions WHERE user_id = $1 AND revoked_at IS NULL", Ct, userId) > 0)
        {
            Assert.True(DateTime.UtcNow < deadline, "sessions were not revoked");
            await Task.Delay(50, Ct);
        }
    }

    [Fact]
    public async Task Refresh_extends_a_session_and_its_failure_revokes()
    {
        await using var s = await OidcScenario.StartAsync(Ct);
        var (userId, subject) = await s.ProvisionAsync("khanh.lam", Password, Ct);
        using var browser = new Browser();
        using (await browser.SignInAsync(s.Host, "khanh.lam", Password, Ct))
        {
            // Only the sign-in matters: its response is released at once.
        }
        var user = await s.SessionOfAsync(browser, userId, Ct);
        using var grpc = new GrpcClients(s.Host);
        var auth = new AuthService.AuthServiceClient(grpc.Web);
        var before = await s.Host.ScalarAsync<string>("SELECT protected_tokens FROM identity_oidc_sessions WHERE session_id = $1", Ct, user.SessionId);

        // A due session is revalidated with the refresh token, once, and keeps working.
        await s.Host.ExecuteAsync("UPDATE identity_oidc_sessions SET access_expires_at = now() - interval '1 second' WHERE session_id = $1", Ct, user.SessionId);
        await Task.WhenAll(Enumerable.Range(0, 5).Select(_ => auth.GetCurrentUserAsync(new GetCurrentUserRequest(), grpc.Browser(user), cancellationToken: Ct).ResponseAsync));
        Assert.True(await s.Host.ScalarAsync<bool>("SELECT access_expires_at > now() + interval '1 minute' FROM identity_oidc_sessions WHERE session_id = $1", Ct, user.SessionId));
        Assert.NotEqual(before, await s.Host.ScalarAsync<string>("SELECT protected_tokens FROM identity_oidc_sessions WHERE session_id = $1", Ct, user.SessionId));

        // Disabled at Keycloak: the next revalidation gets invalid_grant and the session ends at once.
        await s.Realm.AdminSendAsync(HttpMethod.Put, $"users/{subject}", new JsonObject { ["enabled"] = false }, Ct);
        await s.Host.ExecuteAsync("UPDATE identity_oidc_sessions SET access_expires_at = now() - interval '1 second' WHERE session_id = $1", Ct, user.SessionId);
        var clock = Stopwatch.StartNew();
        Assert.Equal(StatusCode.Unauthenticated, await CodeAsync(auth.GetCurrentUserAsync(new GetCurrentUserRequest(), grpc.Browser(user), cancellationToken: Ct)));
        Measurements.Record($"refresh failure to denial: {clock.ElapsedMilliseconds} ms");
        Assert.Equal("idp_session_ended", await s.Host.ScalarAsync<string>("SELECT revoked_reason FROM identity_sessions WHERE id = $1", Ct, user.SessionId));
        // The revocation is a command, so it leaves exactly one audit row.
        Assert.Equal(1L, await s.Host.ScalarAsync<long>(
            "SELECT count(*) FROM audit_records WHERE action = 'identity.session.revoked' AND resource_id = $1", Ct, user.SessionId));
    }

    [Fact]
    public async Task Keycloak_down_denies_due_sessions_but_public_calls_still_work()
    {
        await using var s = await OidcScenario.StartAsync(Ct);
        var (userId, _) = await s.ProvisionAsync("lan.mai", Password, Ct);
        using var browser = new Browser();
        using (await browser.SignInAsync(s.Host, "lan.mai", Password, Ct))
        {
            // Only the sign-in matters: its response is released at once.
        }
        var user = await s.SessionOfAsync(browser, userId, Ct);
        using var grpc = new GrpcClients(s.Host);
        var auth = new AuthService.AuthServiceClient(grpc.Web);
        s.Fault.Down = true;
        await s.Host.ExecuteAsync("UPDATE identity_oidc_sessions SET access_expires_at = now() - interval '1 second' WHERE session_id = $1", Ct, user.SessionId);
        Assert.Equal(StatusCode.Unavailable, await CodeAsync(auth.GetCurrentUserAsync(new GetCurrentUserRequest(), grpc.Browser(user), cancellationToken: Ct)));
        Assert.Equal(StatusCode.Unavailable, await CodeAsync(new UserService.UserServiceClient(grpc.Web)
            .ListUsersAsync(new ListUsersRequest(), grpc.Browser(user), cancellationToken: Ct)));
        // Failing closed is not a logout: the session is kept for when Keycloak answers again.
        Assert.Null(await s.Host.ScalarAsync<string>("SELECT revoked_reason FROM identity_sessions WHERE id = $1", Ct, user.SessionId));
        // Anonymous calls do not depend on Keycloak.
        var pong = await new SystemService.SystemServiceClient(grpc.Web).PingAsync(new PingRequest(), Headers(("origin", s.Host.Origin)), cancellationToken: Ct);
        Assert.Equal("pong", pong.Message);
        using var http = new HttpClient();
        Assert.Equal(HttpStatusCode.OK, (await http.GetAsync(new Uri(s.Host.PublicUrl, "/api/healthz"), Ct)).StatusCode);
    }

    [Fact]
    public async Task Logout_clears_the_cookie_and_ends_the_sso_session()
    {
        await using var s = await OidcScenario.StartAsync(Ct);
        var (userId, subject) = await s.ProvisionAsync("minh.ta", Password, Ct);
        using var browser = new Browser();
        using (await browser.SignInAsync(s.Host, "minh.ta", Password, Ct))
        {
            // Only the sign-in matters: its response is released at once.
        }
        var user = await s.SessionOfAsync(browser, userId, Ct);
        var logout = new Uri(s.Host.PublicUrl, "/api/auth/logout");
        // Cross-site or forged requests change nothing.
        using (var forged = await browser.PostFormAsync(logout, new Dictionary<string, string> { ["csrf"] = "forged" }, s.Host.Origin, Ct))
        {
            Assert.Equal(HttpStatusCode.Forbidden, forged.StatusCode);
        }
        // S5332: a foreign origin the server must refuse; nothing is contacted.
#pragma warning disable S5332
        using (var crossSite = await browser.PostFormAsync(logout, new Dictionary<string, string> { ["csrf"] = user.Token.CsrfToken() }, "http://evil.example", Ct))
#pragma warning restore S5332
        {
            Assert.Equal(HttpStatusCode.Forbidden, crossSite.StatusCode);
        }
        Assert.Null(await s.Host.ScalarAsync<string>("SELECT revoked_reason FROM identity_sessions WHERE id = $1", Ct, user.SessionId));

        using var response = await browser.PostFormAsync(logout, new Dictionary<string, string> { ["csrf"] = user.Token.CsrfToken(), ["returnUrl"] = "/catalog" }, s.Host.Origin, Ct);
        Assert.Equal(HttpStatusCode.Found, response.StatusCode);
        Assert.Contains(response.Headers.GetValues("Set-Cookie"), static c => c.StartsWith("__Host-vietstar_session=;", StringComparison.Ordinal) && c.Contains("Max-Age=0", StringComparison.Ordinal));
        Assert.Null(browser.Cookie(s.Host.PublicUrl, "__Host-vietstar_session"));
        Assert.Equal("logout", await s.Host.ScalarAsync<string>("SELECT revoked_reason FROM identity_sessions WHERE id = $1", Ct, user.SessionId));
        var endSession = response.Headers.Location!;
        Assert.StartsWith(s.Realm.Issuer + "/protocol/openid-connect/logout", endSession.AbsoluteUri, StringComparison.Ordinal);
        var query = HttpUtility.ParseQueryString(endSession.Query);
        Assert.False(string.IsNullOrEmpty(query["id_token_hint"]));
        Assert.Equal(s.Host.PublicUrl.AbsoluteUri + "login", query["post_logout_redirect_uri"]);
        Assert.Equal("signed-out", query["state"]);

        // The browser follows to Keycloak, which ends the SSO session and returns to the login page with the state.
        var (landing, url) = await browser.FollowAsync(endSession, Ct, next => next.Authority == s.Host.PublicUrl.Authority);
        using (landing)
        {
            Assert.Equal(s.Host.PublicUrl.AbsoluteUri + "login?state=signed-out", new Uri(url, landing.Headers.Location!).AbsoluteUri);
        }
        Assert.Empty(await s.Realm.SessionsAsync(subject, Ct));
        // Signing in again needs the password: no SSO session is left.
        var (page, _) = await browser.FollowAsync(new Uri(s.Host.PublicUrl, "/api/auth/login"), Ct);
        using (page)
        {
            Assert.Contains("kc-form-login", await page.Content.ReadAsStringAsync(Ct), StringComparison.Ordinal);
        }
    }

    [Fact]
    public async Task Signing_out_while_keycloak_is_unreachable_still_revokes_the_session()
    {
        await using var s = await OidcScenario.StartAsync(Ct);
        var (userId, _) = await s.ProvisionAsync("tuan.vo", Password, Ct);
        using var browser = new Browser();
        using (await browser.SignInAsync(s.Host, "tuan.vo", Password, Ct))
        {
            // Only the sign-in matters: its response is released at once.
        }
        var user = await s.SessionOfAsync(browser, userId, Ct);
        // Keycloak cannot be reached and the session is due for revalidation: requests fail closed...
        s.Fault.Down = true;
        await s.Host.ExecuteAsync("UPDATE identity_oidc_sessions SET access_expires_at = now() - interval '1 second' WHERE session_id = $1", Ct, user.SessionId);
        using var grpc = new GrpcClients(s.Host);
        var auth = new AuthService.AuthServiceClient(grpc.Web);
        Assert.Equal(StatusCode.Unavailable, await CodeAsync(auth.GetCurrentUserAsync(new GetCurrentUserRequest(), grpc.Browser(user), cancellationToken: Ct)));

        // ...but signing out still ends the session here, not only the cookie.
        using (var response = await browser.PostFormAsync(
            new Uri(s.Host.PublicUrl, "/api/auth/logout"), new Dictionary<string, string> { ["csrf"] = user.Token.CsrfToken() }, s.Host.Origin, Ct))
        {
            Assert.Equal(HttpStatusCode.Found, response.StatusCode);
        }
        Assert.Null(browser.Cookie(s.Host.PublicUrl, "__Host-vietstar_session"));
        Assert.Equal("logout", await s.Host.ScalarAsync<string>("SELECT revoked_reason FROM identity_sessions WHERE id = $1", Ct, user.SessionId));
        Assert.Equal(1L, await s.Host.ScalarAsync<long>("SELECT count(*) FROM audit_records WHERE action = 'identity.session.logged_out' AND resource_id = $1", Ct, user.SessionId));
        // Keycloak's SSO session is ended through the outbox once Keycloak answers again.
        Assert.Equal(1L, await s.Host.ScalarAsync<long>("SELECT count(*) FROM outbox_events WHERE event_type = 'identity.session.ended' AND aggregate_id = $1", Ct, userId));

        // When Keycloak is back, the old cookie value no longer opens a session.
        s.Fault.Down = false;
        Assert.Equal(StatusCode.Unauthenticated, await CodeAsync(auth.GetCurrentUserAsync(new GetCurrentUserRequest(), grpc.Browser(user), cancellationToken: Ct)));
    }

    [Fact]
    public async Task Change_password_goes_to_keycloak_only_with_a_session()
    {
        await using var s = await OidcScenario.StartAsync(Ct);
        await s.ProvisionAsync("ngoc.vu", Password, Ct);
        using var anonymous = new Browser();
        using (var response = await anonymous.GetAsync(new Uri(s.Host.PublicUrl, "/api/auth/change-password"), Ct))
        {
            Assert.Equal("/login", response.Headers.Location!.OriginalString);
        }
        using var browser = new Browser();
        using (await browser.SignInAsync(s.Host, "ngoc.vu", Password, Ct))
        {
            // Only the sign-in matters: its response is released at once.
        }
        using var change = await browser.GetAsync(new Uri(s.Host.PublicUrl, "/api/auth/change-password?returnUrl=/account"), Ct);
        Assert.Equal(HttpStatusCode.Found, change.StatusCode);
        // The handler pushes the authorization request (PAR): the browser sees only client_id and request_uri, so
        // kc_action, PKCE and response_mode travel back-channel. Following it, Keycloak asks for a new password.
        var location = change.Headers.Location!;
        Assert.StartsWith(s.Realm.Issuer + "/protocol/openid-connect/auth", location.AbsoluteUri, StringComparison.Ordinal);
        var query = HttpUtility.ParseQueryString(location.Query);
        Assert.Equal(["client_id", "request_uri"], query.AllKeys.Order(StringComparer.Ordinal));
        var (page, _) = await browser.FollowAsync(location, Ct);
        using (page)
        {
            Assert.Contains("password-new", await page.Content.ReadAsStringAsync(Ct), StringComparison.Ordinal);
        }
    }

    [GeneratedRegex(@"eyJ[A-Za-z0-9_-]+\.eyJ[A-Za-z0-9_-]+")]
    private static partial Regex Jwt();
}
