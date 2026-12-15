using System.Globalization;
using System.Text;
using Mediator;
using Vietstar.Application;
using Vietstar.Catalog.Domain;
using Vietstar.Catalog.Features.PublicRevision;
using Vietstar.Catalog.Features.Sitemap;
using Vietstar.Catalog.Views;
using Vietstar.Hosting;
using Vietstar.SharedKernel;

namespace Vietstar.Server.Catalog;

/// <summary>
/// The website's public origin (<c>VIETSTAR_PUBLIC_URL</c>), used for the sitemap and robots.txt. In development it
/// defaults to the Angular development server (`task dev:web`); production refuses to start without it, since every canonical link would
/// otherwise point at localhost.
/// </summary>
public sealed record PublicSite(string Origin)
{
    public const string DevelopmentOrigin = "http://localhost:4200";

    private static readonly global::System.Buffers.SearchValues<char> Forbidden = global::System.Buffers.SearchValues.Create("/?#@ \"<>'");

    public static PublicSite From(string? value, HostEnvironment environment) => value switch
    {
        not null => new PublicSite(ParseOrigin(value)),
        null when environment == HostEnvironment.Production =>
            throw new InvalidOperationException("VIETSTAR_PUBLIC_URL is required when VIETSTAR_ENVIRONMENT=production"),
        null => new PublicSite(DevelopmentOrigin),
    };

    /// <summary>An http(s) origin without path, query or trailing slash.</summary>
    public static string ParseOrigin(string value)
    {
        ArgumentNullException.ThrowIfNull(value);
        var trimmed = value.Trim().TrimEnd('/');
        string rest;
        if (trimmed.StartsWith("https://", StringComparison.Ordinal))
        {
            rest = trimmed["https://".Length..];
        }
        else if (trimmed.StartsWith("http://", StringComparison.Ordinal))
        {
            rest = trimmed["http://".Length..];
        }
        else
        {
            throw new InvalidOperationException("VIETSTAR_PUBLIC_URL must start with https:// or http://");
        }
        if (rest.Length == 0 || rest.AsSpan().IndexOfAny(Forbidden) >= 0 || rest.Any(char.IsControl))
        {
            throw new InvalidOperationException("VIETSTAR_PUBLIC_URL must be an origin such as https://example.vn");
        }
        return trimmed;
    }

    public string Url(string path) => Origin + path;
}

/// <summary>Sitemaps and robots.txt, byte for byte as the legacy server wrote them.</summary>
public static class WebsiteDocuments
{
    private const string SitemapHead = "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n";
    private const string Namespace = "http://www.sitemaps.org/schemas/sitemap/0.9";

    /// <summary>Staff and account paths that crawlers are asked to skip.</summary>
    public static readonly IReadOnlyList<string> StaffPaths =
        ["/admin", "/dashboard", "/profile", "/sessions", "/login", "/activate", "/reset-password", "/forgot-password"];

    public static string SitemapIndex(PublicSite site, uint productFiles)
    {
        ArgumentNullException.ThrowIfNull(site);
        var output = new StringBuilder(SitemapHead).Append("<sitemapindex xmlns=\"").Append(Namespace).Append("\">\n");
        void File(string path) => output.Append("<sitemap><loc>").Append(Escape(site.Url(path))).Append("</loc></sitemap>\n");
        File("/sitemaps/pages.xml");
        for (uint number = 1; number <= productFiles && number != 0; number++)
        {
            File(string.Create(CultureInfo.InvariantCulture, $"/sitemaps/products-{number}.xml"));
        }
        return output.Append("</sitemapindex>\n").ToString();
    }

    public static string SitemapPages(PublicSite site, IEnumerable<string> categories)
    {
        ArgumentNullException.ThrowIfNull(site);
        var output = new StringBuilder(SitemapHead).Append("<urlset xmlns=\"").Append(Namespace).Append("\">\n");
        IEnumerable<string> paths = ["/", "/products", "/contact"];
        paths = paths.Concat(categories.Where(static code => CatalogCodes.TryParseCategory(code, out _)).Select(static code => $"/products?category={code}"));
        foreach (var path in paths)
        {
            output.Append("<url><loc>").Append(Escape(site.Url(path))).Append("</loc></url>\n");
        }
        return output.Append("</urlset>\n").ToString();
    }

    public static string SitemapProducts(PublicSite site, IEnumerable<PublishedEntry> products)
    {
        ArgumentNullException.ThrowIfNull(site);
        ArgumentNullException.ThrowIfNull(products);
        var output = new StringBuilder(SitemapHead).Append("<urlset xmlns=\"").Append(Namespace).Append("\">\n");
        foreach (var product in products)
        {
            output.Append("<url><loc>").Append(Escape(site.Url($"/products/{product.Slug}"))).Append("</loc><lastmod>")
                .Append(product.UpdatedAt.UtcDateTime.ToString("yyyy-MM-dd'T'HH:mm:ss'Z'", CultureInfo.InvariantCulture))
                .Append("</lastmod></url>\n");
        }
        return output.Append("</urlset>\n").ToString();
    }

    public static string Robots(PublicSite site)
    {
        ArgumentNullException.ThrowIfNull(site);
        var output = new StringBuilder("User-agent: *\nAllow: /\n");
        foreach (var path in StaffPaths.Concat(["/api/", "/vietstar."]))
        {
            output.Append("Disallow: ").Append(path).Append('\n');
        }
        return output.Append("\nSitemap: ").Append(site.Url("/sitemap.xml")).Append('\n').ToString();
    }

    /// <summary>Escapes text for XML and HTML content and attributes.</summary>
    public static string Escape(string text)
    {
        ArgumentNullException.ThrowIfNull(text);
        var output = new StringBuilder(text.Length);
        foreach (var c in text)
        {
            output.Append(c switch
            {
                '&' => "&amp;",
                '<' => "&lt;",
                '>' => "&gt;",
                '"' => "&quot;",
                '\'' => "&#39;",
                _ => null,
            } ?? c.ToString());
        }
        return output.ToString();
    }

    /// <summary>
    /// <c>products-{N}.xml</c> → N (1-based, no leading zero), or null. Follows Rust's <c>u32</c> parsing, which
    /// accepts one leading <c>+</c>.
    /// </summary>
    public static uint? ProductFile(string file)
    {
        ArgumentNullException.ThrowIfNull(file);
        if (!file.StartsWith("products-", StringComparison.Ordinal) || !file.EndsWith(".xml", StringComparison.Ordinal)
            || file.Length < "products-.xml".Length)
        {
            return null;
        }
        var digits = file["products-".Length..^".xml".Length];
        if (digits.StartsWith('0'))
        {
            return null;
        }
        var unsigned = digits.StartsWith('+') ? digits[1..] : digits;
        if (unsigned.Length == 0 || !unsigned.All(char.IsAsciiDigit))
        {
            return null;
        }
        return uint.TryParse(unsigned, NumberStyles.None, CultureInfo.InvariantCulture, out var number) && number > 0 ? number : null;
    }
}

/// <summary>
/// <c>/robots.txt</c>, <c>/sitemap.xml</c> and <c>/sitemaps/*</c>. The four public pages themselves are rendered by
/// the Angular application (server-side rendering), not by this server.
/// </summary>
internal static class WebsiteEndpoints
{
    private const string PublicCache = "public, max-age=3600";

    public static void Map(IEndpointRouteBuilder endpoints)
    {
        endpoints.MapGet("/robots.txt", (PublicSite site) =>
            Text("text/plain; charset=utf-8", WebsiteDocuments.Robots(site)));
        endpoints.MapGet("/sitemap.xml", SitemapIndexAsync);
        endpoints.MapGet("/sitemaps/{file}", SitemapFileAsync);
        endpoints.MapGet(RevisionRoute, (Delegate)RevisionAsync);
    }

    /// <summary>
    /// The web renderer's page-cache key (<see cref="GetPublicRevision"/>). Internal: Caddy routes no path outside
    /// <c>/api</c>, media, robots and sitemaps here except gRPC-Web, and every request Caddy forwards carries
    /// X-Forwarded-For, which is refused.
    /// </summary>
    internal const string RevisionRoute = "/internal/catalog-revision";

    private static async Task<IResult> RevisionAsync(HttpContext http)
    {
        if (http.Request.Headers.ContainsKey("X-Forwarded-For"))
        {
            return Results.NotFound();
        }
        http.Response.Headers.CacheControl = "no-store";
        var revision = await AnonymousAsync(http, new GetPublicRevision()).ConfigureAwait(false);
        return revision is null
            ? Results.StatusCode(StatusCodes.Status503ServiceUnavailable)
            : Results.Text(revision, "text/plain; charset=utf-8");
    }

    private static async Task<IResult> SitemapIndexAsync(HttpContext http, PublicSite site)
    {
        var summary = await AnonymousAsync(http, new GetPublishedSummary()).ConfigureAwait(false);
        if (summary is null)
        {
            return Results.StatusCode(StatusCodes.Status503ServiceUnavailable);
        }
        var files = (ulong)Math.Max(summary.Count, 0);
        var count = (files + GetPublishedIndex.PageSize - 1) / GetPublishedIndex.PageSize;
        return Xml(WebsiteDocuments.SitemapIndex(site, (uint)Math.Min(count, uint.MaxValue)));
    }

    private static async Task<IResult> SitemapFileAsync(HttpContext http, PublicSite site, string file)
    {
        if (file == "pages.xml")
        {
            var summary = await AnonymousAsync(http, new GetPublishedSummary()).ConfigureAwait(false);
            return summary is null
                ? Results.StatusCode(StatusCodes.Status503ServiceUnavailable)
                : Xml(WebsiteDocuments.SitemapPages(site, summary.Categories));
        }
        if (WebsiteDocuments.ProductFile(file) is not { } number)
        {
            return Results.NotFound();
        }
        if (number - 1 > int.MaxValue)
        {
            return Results.NotFound();
        }
        var entries = await AnonymousAsync(http, new GetPublishedIndex((int)(number - 1))).ConfigureAwait(false);
        return entries switch
        {
            null => Results.StatusCode(StatusCodes.Status503ServiceUnavailable),
            { Count: 0 } => Results.NotFound(),
            _ => Xml(WebsiteDocuments.SitemapProducts(site, entries)),
        };
    }

    /// <summary>Runs a public query for this request as an anonymous visitor; any failure is null (503, as in the legacy server).</summary>
    internal static async Task<T?> AnonymousAsync<T>(HttpContext http, IAppQuery<T> query)
        where T : class
    {
        var context = http.RequestServices.GetRequiredService<RequestContext>();
        if (!context.IsSet)
        {
            context.Set(new OperationContext(RequestId.Generate(), CorrelationId.Generate(), null, Actor.Anonymous));
        }
        try
        {
            return await http.RequestServices.GetRequiredService<ISender>().Send(query, http.RequestAborted).ConfigureAwait(false);
        }
        catch (Exception error) when (MediaEndpoints.IsFailure(error, http))
        {
            return null;
        }
    }

    private static CachedText Xml(string body) => Text("application/xml; charset=utf-8", body);

    private static CachedText Text(string contentType, string body) => new(contentType, body);

    /// <summary>A text body with the legacy public cache header.</summary>
    private sealed class CachedText(string contentType, string body) : IResult
    {
        public Task ExecuteAsync(HttpContext httpContext)
        {
            httpContext.Response.StatusCode = StatusCodes.Status200OK;
            httpContext.Response.ContentType = contentType;
            httpContext.Response.Headers.CacheControl = PublicCache;
            return httpContext.Response.WriteAsync(body, httpContext.RequestAborted);
        }
    }
}
