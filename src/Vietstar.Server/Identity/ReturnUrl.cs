namespace Vietstar.Server.Identity;

/// <summary>
/// Post-login redirect targets (port of the web client's <c>safeRedirectTarget</c>): only same-origin relative paths,
/// never a public page, never an API path. Control characters and backslashes are refused outright because URL
/// parsers drop or reinterpret them (<c>/\t/evil.example</c> would become <c>//evil.example</c>).
/// </summary>
public static class ReturnUrl
{
    public const string StaffHome = "/dashboard";

    private static readonly Uri Base = new("https://redirect.invalid/");
    private static readonly string[] PublicPaths = ["/login", "/forgot-password", "/reset-password", "/activate"];
    private static readonly string[] WebsitePaths = ["/products", "/contact", "/privacy"];
    private static readonly string[] ServerPaths = ["/api", "/vietstar.", "/grpc.", "/media"];

    public static string Safe(string? target)
    {
        if (string.IsNullOrEmpty(target) || target[0] != '/' || target.Length > 2048 || target.Any(static c => c < 0x20 || c == 0x7f || c == '\\'))
        {
            return StaffHome;
        }
        if (!Uri.TryCreate(Base, target, out var url) || url.Scheme != Base.Scheme || url.Authority != Base.Authority || !url.IsDefaultPort)
        {
            return StaffHome;
        }
        var path = url.AbsolutePath;
        return IsPublic(path) || ServerPaths.Any(p => Matches(path, p) || path.StartsWith(p, StringComparison.Ordinal))
            ? StaffHome
            : path + url.Query + url.Fragment;
    }

    private static bool IsPublic(string path) =>
        path == "/" || WebsitePaths.Any(p => Matches(path, p)) || PublicPaths.Any(p => Matches(path, p));

    private static bool Matches(string path, string prefix) =>
        path == prefix || path.StartsWith(prefix + "/", StringComparison.Ordinal);
}
