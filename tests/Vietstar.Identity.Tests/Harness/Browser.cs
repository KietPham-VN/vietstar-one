using System.Net;
using System.Text.RegularExpressions;

namespace Vietstar.Identity.Tests.Harness;

/// <summary>
/// A scripted browser: per-host cookie jars, no automatic redirects, and Keycloak's login form filled in. It sends
/// exactly what a browser would send, so the server's own state, nonce, PKCE and cookie handling is exercised.
/// </summary>
public sealed partial class Browser : IDisposable
{
    private readonly HttpClient _http = new(new SocketsHttpHandler { AllowAutoRedirect = false, UseCookies = false }) { Timeout = TimeSpan.FromSeconds(30) };
    private readonly Dictionary<string, Dictionary<string, string>> _jars = [];

    public string? Cookie(Uri site, string name) => Jar(site).GetValueOrDefault(name);

    public IReadOnlyList<string> CookieNames(Uri site) => [.. Jar(site).Keys];

    public void SetCookie(Uri site, string name, string? value)
    {
        if (value is null)
        {
            Jar(site).Remove(name);
        }
        else
        {
            Jar(site)[name] = value;
        }
    }

    public async Task<HttpResponseMessage> GetAsync(Uri url, CancellationToken cancellationToken)
    {
        using var request = new HttpRequestMessage(HttpMethod.Get, url);
        return await SendAsync(request, cancellationToken);
    }

    public async Task<HttpResponseMessage> PostFormAsync(Uri url, IReadOnlyDictionary<string, string> fields, string? origin, CancellationToken cancellationToken)
    {
        using var request = new HttpRequestMessage(HttpMethod.Post, url) { Content = new FormUrlEncodedContent(fields) };
        if (origin is not null)
        {
            request.Headers.Add("Origin", origin);
        }
        return await SendAsync(request, cancellationToken);
    }

    public async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
    {
        var jar = Jar(request.RequestUri!);
        if (jar.Count > 0)
        {
            request.Headers.Add("Cookie", string.Join("; ", jar.Select(static c => $"{c.Key}={c.Value}")));
        }
        var response = await _http.SendAsync(request, cancellationToken);
        if (response.Headers.TryGetValues("Set-Cookie", out var cookies))
        {
            foreach (var cookie in cookies)
            {
                var pair = cookie.Split(';', 2)[0];
                var equals = pair.IndexOf('=', StringComparison.Ordinal);
                var (name, value) = (pair[..equals].Trim(), pair[(equals + 1)..]);
                var expired = cookie.Contains("Max-Age=0", StringComparison.OrdinalIgnoreCase)
                    || cookie.Contains("expires=Thu, 01 Jan 1970", StringComparison.OrdinalIgnoreCase)
                    || value.Length == 0;
                SetCookie(request.RequestUri!, name, expired ? null : value);
            }
        }
        return response;
    }

    /// <summary>Starts at <paramref name="start"/> and follows redirects until a non-redirect or <paramref name="stop"/> says so.</summary>
    public async Task<(HttpResponseMessage Response, Uri Url)> FollowAsync(Uri start, CancellationToken cancellationToken, Func<Uri, bool>? stop = null)
    {
        var url = start;
        for (var hop = 0; hop < 10; hop++)
        {
            var response = await GetAsync(url, cancellationToken);
            if (response.StatusCode is not (HttpStatusCode.Redirect or HttpStatusCode.Found or HttpStatusCode.SeeOther or HttpStatusCode.TemporaryRedirect))
            {
                return (response, url);
            }
            var next = new Uri(url, response.Headers.Location!);
            if (stop?.Invoke(next) == true)
            {
                return (response, url);
            }
            response.Dispose();
            url = next;
        }
        throw new InvalidOperationException("too many redirects");
    }

    /// <summary>
    /// The whole sign-in: the app's login endpoint, Keycloak's login form, and back to the app's callback. Returns the
    /// callback's response (a redirect to the target, or to the login page with an error).
    /// </summary>
    public async Task<HttpResponseMessage> SignInAsync(IdentityHost host, string username, string password, CancellationToken cancellationToken, string returnUrl = "/catalog")
    {
        var (page, pageUrl) = await FollowAsync(new Uri(host.PublicUrl, $"/api/auth/login?returnUrl={Uri.EscapeDataString(returnUrl)}"), cancellationToken);
        using (page)
        {
            var callback = await SubmitLoginFormAsync(page, pageUrl, username, password, cancellationToken);
            Assert.True(callback.AbsoluteUri.StartsWith(host.PublicUrl.AbsoluteUri + "api/auth/callback", StringComparison.Ordinal), "Keycloak did not return to the callback");
            return await GetAsync(callback, cancellationToken);
        }
    }

    /// <summary>Posts Keycloak's login form; returns where Keycloak redirects (the app's callback on success).</summary>
    public async Task<Uri> SubmitLoginFormAsync(HttpResponseMessage page, Uri pageUrl, string username, string password, CancellationToken cancellationToken)
    {
        var html = await page.Content.ReadAsStringAsync(cancellationToken);
        var form = LoginForm().Match(html);
        Assert.True(form.Success, "Keycloak login form not found");
        var action = Action().Match(form.Value);
        Assert.True(action.Success, "Keycloak login form has no action");
        using var response = await PostFormAsync(
            new Uri(pageUrl, WebUtility.HtmlDecode(action.Groups[1].Value)),
            new Dictionary<string, string> { ["username"] = username, ["password"] = password, ["credentialId"] = "" },
            null,
            cancellationToken);
        if (response.StatusCode != HttpStatusCode.Found)
        {
            throw new LoginRejectedException((int)response.StatusCode, await response.Content.ReadAsStringAsync(cancellationToken));
        }
        return new Uri(pageUrl, response.Headers.Location!);
    }

    [GeneratedRegex("<form\\b[^>]*\\bid=\"kc-form-login\"[^>]*>", RegexOptions.IgnoreCase)]
    private static partial Regex LoginForm();

    [GeneratedRegex("\\baction=\"([^\"]+)\"", RegexOptions.IgnoreCase)]
    private static partial Regex Action();

    private Dictionary<string, string> Jar(Uri site)
    {
        var key = site.Authority;
        if (!_jars.TryGetValue(key, out var jar))
        {
            _jars[key] = jar = [];
        }
        return jar;
    }

    public void Dispose() => _http.Dispose();
}

/// <summary>Keycloak answered the login form without redirecting (wrong password, locked account...).</summary>
public sealed class LoginRejectedException(int status, string html) : Exception($"Keycloak rejected the login form ({status})")
{
    public string Html { get; } = html;
}
