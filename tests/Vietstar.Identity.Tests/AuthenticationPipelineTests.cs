using System.Net;
using Grpc.Core;
using Microsoft.AspNetCore.Authentication;
using Microsoft.Extensions.DependencyInjection;
using Vietstar.Identity.Tests.Harness;
using Vietstar.Identity.V1;
using Vietstar.Server.Identity;
using static Vietstar.Identity.Tests.Harness.GrpcClients;

namespace Vietstar.Identity.Tests;

/// <summary>
/// Regression for a stack overflow: with the OpenID Connect handler as the only scheme, ASP.NET Core made it the
/// implicit default, the automatic authentication middleware authenticated every request with it, and its sign-in
/// scheme resolved back to itself. Runs without Keycloak (the handler only contacts it on a challenge).
/// </summary>
public sealed class AuthenticationPipelineTests
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private static readonly Dictionary<string, string> UnreachableKeycloak = new()
    {
        ["VIETSTAR_OIDC_AUTHORITY"] = "http://127.0.0.1:9/realms/unreachable",
        ["VIETSTAR_OIDC_CLIENT_ID"] = "vietstar-web",
        ["VIETSTAR_OIDC_CLIENT_SECRET"] = "synthetic-test-secret",
        ["VIETSTAR_PUBLIC_URL"] = "http://127.0.0.1:9",
        ["VIETSTAR_OIDC_REQUIRE_HTTPS_METADATA"] = "0",
    };

    [Fact]
    public async Task The_openid_connect_handler_is_never_the_default_scheme()
    {
        await using var h = await IdentityHost.StartAsync(null, UnreachableKeycloak, Ct, listen: true);
        var schemes = h.Services.GetRequiredService<IAuthenticationSchemeProvider>();
        Assert.Equal(IdentityServer.NoneScheme, (await schemes.GetDefaultAuthenticateSchemeAsync())!.Name);
        Assert.Equal(IdentityServer.NoneScheme, (await schemes.GetDefaultChallengeSchemeAsync())!.Name);

        // Plain HTTP, the session-only auth endpoints and gRPC all complete instead of recursing.
        using var http = new HttpClient(new SocketsHttpHandler { AllowAutoRedirect = false }) { Timeout = TimeSpan.FromSeconds(10) };
        Assert.Equal(HttpStatusCode.OK, (await http.GetAsync(new Uri(h.PublicUrl, "/api/healthz"), Ct)).StatusCode);
        using var ready = await http.GetAsync(new Uri(h.PublicUrl, "/api/readyz"), Ct);
        Assert.Equal(HttpStatusCode.OK, ready.StatusCode);
        Assert.Equal("ready", await ready.Content.ReadAsStringAsync(Ct));
        using var change = await http.GetAsync(new Uri(h.PublicUrl, "/api/auth/change-password"), Ct);
        Assert.Equal("/login", change.Headers.Location!.OriginalString);
        using var grpc = new GrpcClients(h);
        var current = await new AuthService.AuthServiceClient(grpc.Web).GetCurrentUserAsync(new GetCurrentUserRequest(), grpc.Browser(h.Admin), cancellationToken: Ct);
        Assert.Equal("root.admin", current.User.Username);
        Assert.Equal(StatusCode.Unauthenticated, await CodeAsync(new AuthService.AuthServiceClient(grpc.Web)
            .GetCurrentUserAsync(new GetCurrentUserRequest(), Headers(("origin", h.Origin)), cancellationToken: Ct)));
    }

    [Fact]
    public async Task Sign_in_while_keycloak_is_unreachable_is_explained_not_a_server_error()
    {
        await using var h = await IdentityHost.StartAsync(null, UnreachableKeycloak, Ct, listen: true);
        using var http = new HttpClient(new SocketsHttpHandler { AllowAutoRedirect = false }) { Timeout = TimeSpan.FromSeconds(30) };
        using var login = await http.GetAsync(new Uri(h.PublicUrl, "/api/auth/login?returnUrl=%2Fprofile"), Ct);
        Assert.Equal(HttpStatusCode.Redirect, login.StatusCode);
        Assert.Equal("/login?error=provider_unavailable", login.Headers.Location!.OriginalString);
        Assert.Equal("no-store", login.Headers.CacheControl?.ToString());
    }
}
