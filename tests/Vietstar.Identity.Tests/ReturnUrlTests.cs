using Vietstar.Server.Identity;

namespace Vietstar.Identity.Tests;

/// <summary>The post-login target accepts only same-origin application paths (port of the web client's safeRedirectTarget).</summary>
public sealed class ReturnUrlTests
{
    [Theory]
    [InlineData("/catalog", "/catalog")]
    [InlineData("/catalog/products?page=2#top", "/catalog/products?page=2#top")]
    [InlineData("/users/0193-ab", "/users/0193-ab")]
    [InlineData("/dashboard", "/dashboard")]
    // Encoded slashes stay a same-origin path, as in the browser (not an open redirect).
    [InlineData("/%2F/evil.example", "/%2F/evil.example")]
    public void Application_paths_are_kept(string target, string expected) => Assert.Equal(expected, ReturnUrl.Safe(target));

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData("catalog")]
    [InlineData("https://evil.example/")]
    [InlineData("//evil.example/x")]
    [InlineData("/\\evil.example")]
    [InlineData("\\\\evil.example")]
    [InlineData("/\t/evil.example")]
    [InlineData("/\n/evil.example")]
    [InlineData("/\u007f")]
    [InlineData("javascript:alert(1)")]
    [InlineData("/login")]
    [InlineData("/login?error=x")]
    [InlineData("/activate/token")]
    [InlineData("/reset-password")]
    [InlineData("/forgot-password")]
    [InlineData("/")]
    [InlineData("/products/abc")]
    [InlineData("/contact")]
    [InlineData("/privacy")]
    [InlineData("/api/auth/logout")]
    [InlineData("/api")]
    [InlineData("/vietstar.identity.v1.AuthService/Login")]
    [InlineData("/media/x.jpg")]
    public void Open_redirects_and_public_pages_fall_back_to_the_dashboard(string? target) => Assert.Equal(ReturnUrl.StaffHome, ReturnUrl.Safe(target));

    [Fact]
    public void Dot_segments_cannot_climb_into_a_public_page()
    {
        Assert.Equal(ReturnUrl.StaffHome, ReturnUrl.Safe("/catalog/../login"));
        Assert.Equal("/users", ReturnUrl.Safe("/catalog/../users"));
    }
}
