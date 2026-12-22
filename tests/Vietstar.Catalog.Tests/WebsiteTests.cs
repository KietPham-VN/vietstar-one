using System.Net;
using Vietstar.Catalog.Domain;
using Vietstar.Catalog.Features.CreateProduct;
using Vietstar.Catalog.Features.UpdateSiteContact;
using Vietstar.Catalog.Tests.Support;
using Vietstar.Catalog.Views;
using Vietstar.Hosting;
using Vietstar.Server.Catalog;

namespace Vietstar.Catalog.Tests;

/// <summary>robots.txt and sitemaps: the legacy snapshots, byte for byte, and the HTTP endpoints.</summary>
public sealed class WebsiteTests
{
    private static readonly PublicSite Site = new("https://vietstar.example");

    private static DateTimeOffset At(int day) => new(2026, 11, day, 8, 30, 0, TimeSpan.Zero);

    [Fact]
    public void snapshot_sitemaps_robots_and_document()
    {
        Assert.Equal(
            """
            <?xml version="1.0" encoding="UTF-8"?>
            <sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
            <sitemap><loc>https://vietstar.example/sitemaps/pages.xml</loc></sitemap>
            <sitemap><loc>https://vietstar.example/sitemaps/products-1.xml</loc></sitemap>
            <sitemap><loc>https://vietstar.example/sitemaps/products-2.xml</loc></sitemap>
            </sitemapindex>

            """.ReplaceLineEndings("\n"),
            WebsiteDocuments.SitemapIndex(Site, 2));
        Assert.Equal(
            """
            <?xml version="1.0" encoding="UTF-8"?>
            <urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
            <url><loc>https://vietstar.example/</loc></url>
            <url><loc>https://vietstar.example/products</loc></url>
            <url><loc>https://vietstar.example/contact</loc></url>
            <url><loc>https://vietstar.example/products?category=grinder</loc></url>
            </urlset>

            """.ReplaceLineEndings("\n"),
            WebsiteDocuments.SitemapPages(Site, ["grinder", "espresso-machine"]));
        Assert.Equal(
            """
            <?xml version="1.0" encoding="UTF-8"?>
            <urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
            <url><loc>https://vietstar.example/products/mahlkonig-ek43</loc><lastmod>2026-11-06T08:30:00Z</lastmod></url>
            <url><loc>https://vietstar.example/products/san-pham-2</loc><lastmod>2026-11-05T08:30:00Z</lastmod></url>
            </urlset>

            """.ReplaceLineEndings("\n"),
            WebsiteDocuments.SitemapProducts(Site, [new PublishedEntry("mahlkonig-ek43", At(6)), new PublishedEntry("san-pham-2", At(5))]));
        Assert.Equal(
            """
            User-agent: *
            Allow: /
            Disallow: /admin
            Disallow: /dashboard
            Disallow: /profile
            Disallow: /sessions
            Disallow: /login
            Disallow: /activate
            Disallow: /reset-password
            Disallow: /forgot-password
            Disallow: /api/
            Disallow: /vietstar.

            Sitemap: https://vietstar.example/sitemap.xml

            """.ReplaceLineEndings("\n"),
            WebsiteDocuments.Robots(Site));
    }

    [Fact]
    public void sitemap_text_is_escaped()
    {
        Assert.Equal("a&amp;b&lt;c&gt;&quot;&#39;đ", WebsiteDocuments.Escape("a&b<c>\"'đ"));
        Assert.Contains("<loc>https://vietstar.example/products?category=spare_part</loc>",
            WebsiteDocuments.SitemapPages(Site, ["spare_part"]), StringComparison.Ordinal);
    }

    [Fact]
    public void product_sitemap_names_are_strict()
    {
        Assert.Equal(1u, WebsiteDocuments.ProductFile("products-1.xml"));
        Assert.Equal(12u, WebsiteDocuments.ProductFile("products-12.xml"));
        Assert.Equal(3u, WebsiteDocuments.ProductFile("products-+3.xml"));
        foreach (var bad in new[] { "products-0.xml", "products-01.xml", "products-.xml", "products-1.txt", "products-x.xml", "products--1.xml", "products-4294967296.xml", "pages.xml" })
        {
            Assert.Null(WebsiteDocuments.ProductFile(bad));
        }
    }

    [Fact]
    public void public_origins_are_plain_http_origins()
    {
        Assert.Equal("https://vietstar.vn", PublicSite.ParseOrigin("https://vietstar.vn/"));
        Assert.Equal("http://localhost:5173", PublicSite.ParseOrigin("http://localhost:5173"));
        foreach (var bad in new[] { "vietstar.vn", "https://", "https://vietstar.vn/shop", "https://a.vn?x=1", "javascript:alert(1)", "https://a.vn\"><script>" })
        {
            Assert.Throws<InvalidOperationException>(() => PublicSite.ParseOrigin(bad));
        }
        Assert.Equal(PublicSite.DevelopmentOrigin, PublicSite.From(null, HostEnvironment.Development).Origin);
        Assert.Throws<InvalidOperationException>(() => PublicSite.From(null, HostEnvironment.Production));
    }

    [Fact]
    public async Task robots_and_sitemaps_are_served_with_public_caching()
    {
        await using var host = await CatalogHost.StartAsync(listen: true, publicUrl: "https://vietstar.example/");
        using var http = new HttpClient { BaseAddress = host.HttpAddress };

        using var robots = await http.GetAsync(new Uri("/robots.txt", UriKind.Relative), TestContext.Current.CancellationToken);
        Assert.Equal(HttpStatusCode.OK, robots.StatusCode);
        Assert.Equal("text/plain; charset=utf-8", string.Join(", ", robots.Content.Headers.NonValidated["Content-Type"]));
        Assert.Equal("public, max-age=3600", string.Join(", ", robots.Headers.NonValidated["Cache-Control"]));
        Assert.Equal(WebsiteDocuments.Robots(Site), await robots.Content.ReadAsStringAsync(TestContext.Current.CancellationToken));

        // An empty catalog has the pages file only.
        using var empty = await http.GetAsync(new Uri("/sitemap.xml", UriKind.Relative), TestContext.Current.CancellationToken);
        Assert.Equal("application/xml; charset=utf-8", string.Join(", ", empty.Content.Headers.NonValidated["Content-Type"]));
        Assert.Equal("public, max-age=3600", string.Join(", ", empty.Headers.NonValidated["Cache-Control"]));
        Assert.Equal(WebsiteDocuments.SitemapIndex(Site, 0), await empty.Content.ReadAsStringAsync(TestContext.Current.CancellationToken));
        Assert.Equal(HttpStatusCode.NotFound, (await http.GetAsync(new Uri("/sitemaps/products-1.xml", UriKind.Relative), TestContext.Current.CancellationToken)).StatusCode);

        // Published products appear; drafts do not.
        var grinder = await host.SendAsync<ProductView>(new CreateProduct(Fixtures.Input("ek43") with { Category = "grinder" }), host.Admin);
        var live = await host.TransitionAsync(await host.UploadAsync(grinder, ""), Transition.Publish);
        await host.CreateAsync("still-a-draft");

        Assert.Equal(WebsiteDocuments.SitemapIndex(Site, 1), await http.GetStringAsync(new Uri("/sitemap.xml", UriKind.Relative), TestContext.Current.CancellationToken));
        Assert.Equal(WebsiteDocuments.SitemapPages(Site, ["grinder"]), await http.GetStringAsync(new Uri("/sitemaps/pages.xml", UriKind.Relative), TestContext.Current.CancellationToken));
        var products = await http.GetStringAsync(new Uri("/sitemaps/products-1.xml", UriKind.Relative), TestContext.Current.CancellationToken);
        Assert.Equal(WebsiteDocuments.SitemapProducts(Site, [new PublishedEntry("ek43", live.UpdatedAt)]), products);
        Assert.DoesNotContain("still-a-draft", products, StringComparison.Ordinal);
        foreach (var missing in new[] { "/sitemaps/products-2.xml", "/sitemaps/products-01.xml", "/sitemaps/other.xml" })
        {
            Assert.Equal(HttpStatusCode.NotFound, (await http.GetAsync(new Uri(missing, UriKind.Relative), TestContext.Current.CancellationToken)).StatusCode);
        }
    }

    [Fact]
    public async Task the_catalog_revision_changes_with_every_public_change_and_is_internal()
    {
        await using var host = await CatalogHost.StartAsync(listen: true, publicUrl: "https://vietstar.example/");
        using var http = new HttpClient { BaseAddress = host.HttpAddress };
        var seen = new List<string>();
        async Task<string> Revision()
        {
            using var response = await http.GetAsync(new Uri(WebsiteEndpoints.RevisionRoute, UriKind.Relative), TestContext.Current.CancellationToken);
            Assert.Equal(HttpStatusCode.OK, response.StatusCode);
            Assert.Equal("no-store", string.Join(", ", response.Headers.NonValidated["Cache-Control"]));
            var value = await response.Content.ReadAsStringAsync(TestContext.Current.CancellationToken);
            Assert.DoesNotContain(value, seen);
            seen.Add(value);
            return value;
        }

        var empty = await Revision();
        Assert.Equal(empty, await http.GetStringAsync(new Uri(WebsiteEndpoints.RevisionRoute, UriKind.Relative), TestContext.Current.CancellationToken));
        // A draft is on no public page: creating it and giving it a photograph changes nothing.
        var product = await host.CreateAsync("revision-grinder");
        product = await host.UploadAsync(product, "");
        Assert.Equal(empty, await http.GetStringAsync(new Uri(WebsiteEndpoints.RevisionRoute, UriKind.Relative), TestContext.Current.CancellationToken));
        product = await host.TransitionAsync(product, Transition.Publish);
        await Revision();
        product = await host.UploadAsync(product, "");
        await Revision();
        // Once published, always counted: leaving the website raises the product's version and so the value, which
        // can therefore never return to one an earlier set of published products had.
        await host.TransitionAsync(product, Transition.Archive);
        await Revision();
        await host.SendAsync<SiteContactView>(new UpdateSiteContact(0, new SiteContact { CompanyName = "Vietstar" }), host.Admin);
        await Revision();

        // Caddy forwards every request with X-Forwarded-For: through the edge the revision does not exist.
        using var forwarded = new HttpRequestMessage(HttpMethod.Get, new Uri(WebsiteEndpoints.RevisionRoute, UriKind.Relative));
        forwarded.Headers.Add("X-Forwarded-For", "203.0.113.7");
        Assert.Equal(HttpStatusCode.NotFound, (await http.SendAsync(forwarded, TestContext.Current.CancellationToken)).StatusCode);
    }

    [Fact]
    public async Task sitemaps_are_unavailable_without_the_database()
    {
        await using var host = await CatalogHost.StartAsync(listen: true, services: CatalogHost.WithoutDatabase);
        using var http = new HttpClient { BaseAddress = host.HttpAddress };
        Assert.Equal(HttpStatusCode.ServiceUnavailable, (await http.GetAsync(new Uri("/sitemap.xml", UriKind.Relative), TestContext.Current.CancellationToken)).StatusCode);
        Assert.Equal(HttpStatusCode.ServiceUnavailable, (await http.GetAsync(new Uri("/sitemaps/pages.xml", UriKind.Relative), TestContext.Current.CancellationToken)).StatusCode);
        Assert.Equal(HttpStatusCode.ServiceUnavailable, (await http.GetAsync(new Uri("/sitemaps/products-1.xml", UriKind.Relative), TestContext.Current.CancellationToken)).StatusCode);
        Assert.Equal(HttpStatusCode.ServiceUnavailable, (await http.GetAsync(new Uri(WebsiteEndpoints.RevisionRoute, UriKind.Relative), TestContext.Current.CancellationToken)).StatusCode);
        // robots.txt needs no database.
        Assert.Equal(HttpStatusCode.OK, (await http.GetAsync(new Uri("/robots.txt", UriKind.Relative), TestContext.Current.CancellationToken)).StatusCode);
    }
}
