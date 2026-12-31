using System.Net;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Vietstar.Catalog.Domain;
using Vietstar.Catalog.Features.GetMediaAccess;
using Vietstar.Catalog.Media;
using Vietstar.Catalog.Tests.Support;
using Vietstar.SharedKernel;
using Vietstar.Transport.Grpc;

namespace Vietstar.Catalog.Tests;

/// <summary>
/// <c>/media/catalog/{image}/{variant}</c> over the HTTP listener: public caching and revalidation for published
/// products, private no-store responses for staff browsing drafts, and the legacy status codes.
/// </summary>
public sealed class MediaEndpointTests
{
    private static HttpRequestMessage Get(Guid image, string variant, string? cookie = null, string? ifNoneMatch = null)
    {
        var request = new HttpRequestMessage(HttpMethod.Get, new Uri($"/media/catalog/{image}/{variant}", UriKind.Relative));
        if (cookie is not null)
        {
            request.Headers.Add("Cookie", $"{WebSecurity.SecureCookie}={cookie}");
        }
        if (ifNoneMatch is not null)
        {
            request.Headers.TryAddWithoutValidation("If-None-Match", ifNoneMatch);
        }
        return request;
    }

    /// <summary>A header exactly as sent (not re-formatted by the client's parser).</summary>
    private static string? Header(HttpResponseMessage response, string name)
    {
        if (response.Headers.NonValidated.TryGetValues(name, out var values))
        {
            return string.Join(", ", values);
        }
        return response.Content.Headers.NonValidated.TryGetValues(name, out var content) ? string.Join(", ", content) : null;
    }

    [Fact]
    public async Task published_photographs_are_public_and_revalidated_from_the_database()
    {
        await using var host = await CatalogHost.StartAsync(listen: true);
        using var http = new HttpClient { BaseAddress = host.HttpAddress };
        var product = await host.CreateAsync("public-photo");
        var live = await host.TransitionAsync(await host.UploadAsync(product, ""), Transition.Publish);
        var image = live.Images[0].Id;

        using var response = await http.SendAsync(Get(image, "display"), TestContext.Current.CancellationToken);
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.Equal("image/jpeg", Header(response, "Content-Type"));
        Assert.Equal("public, no-cache", Header(response, "Cache-Control"));
        Assert.Equal($"\"{image}-display\"", Header(response, "ETag"));
        Assert.Equal("nosniff", Header(response, "X-Content-Type-Options"));
        Assert.Equal("default-src 'none'; sandbox", Header(response, "Content-Security-Policy"));
        Assert.Null(Header(response, "Vary"));
        var bytes = await response.Content.ReadAsByteArrayAsync(TestContext.Current.CancellationToken);
        Assert.Equal([0xFF, 0xD8], bytes[..2]);
        var stored = await host.Media.GetAsync(ImageKeys.For(product.Id, image).Display, TestContext.Current.CancellationToken);
        Assert.Equal(stored, bytes);

        using var thumbnail = await http.SendAsync(Get(image, "thumbnail"), TestContext.Current.CancellationToken);
        Assert.Equal(HttpStatusCode.OK, thumbnail.StatusCode);
        Assert.Equal($"\"{image}-thumbnail\"", Header(thumbnail, "ETag"));

        using var webp = await http.SendAsync(Get(image, "webp-800"), TestContext.Current.CancellationToken);
        Assert.Equal((HttpStatusCode.OK, "image/webp"), (webp.StatusCode, Header(webp, "Content-Type")));
        Assert.Equal("public, no-cache", Header(webp, "Cache-Control"));
        Assert.Equal($"\"{image}-webp-800\"", Header(webp, "ETag"));
        using var unchanged = await http.SendAsync(Get(image, "webp-800", ifNoneMatch: $"\"{image}-webp-800\""), TestContext.Current.CancellationToken);
        Assert.Equal(HttpStatusCode.NotModified, unchanged.StatusCode);
        // A 640-pixel photograph has no 1200-pixel rendition.
        using var larger = await http.SendAsync(Get(image, "webp-1200"), TestContext.Current.CancellationToken);
        Assert.Equal((HttpStatusCode.NotFound, "no-store"), (larger.StatusCode, Header(larger, "Cache-Control")));

        // Revalidation: 304 without reading the object, which may even be gone.
        await host.Media.DeleteQuietlyAsync([ImageKeys.For(product.Id, image).Display], TestContext.Current.CancellationToken);
        using var revalidated = await http.SendAsync(Get(image, "display", ifNoneMatch: $"W/\"{image}-display\""), TestContext.Current.CancellationToken);
        Assert.Equal(HttpStatusCode.NotModified, revalidated.StatusCode);
        Assert.Equal("public, no-cache", Header(revalidated, "Cache-Control"));
        Assert.Equal($"\"{image}-display\"", Header(revalidated, "ETag"));
        using var star = await http.SendAsync(Get(image, "display", ifNoneMatch: "*"), TestContext.Current.CancellationToken);
        Assert.Equal(HttpStatusCode.NotModified, star.StatusCode);
        // A missing object is a 404 that no cache keeps, without the rendition headers.
        using var missing = await http.SendAsync(Get(image, "display", ifNoneMatch: $"\"{image}-thumbnail\""), TestContext.Current.CancellationToken);
        Assert.Equal(HttpStatusCode.NotFound, missing.StatusCode);
        Assert.Equal("no-store", Header(missing, "Cache-Control"));
        Assert.Null(Header(missing, "ETag"));

        // Unpublishing stops public serving at once.
        await host.TransitionAsync(live, Transition.Unpublish);
        using var hidden = await http.SendAsync(Get(image, "thumbnail", ifNoneMatch: $"\"{image}-thumbnail\""), TestContext.Current.CancellationToken);
        Assert.Equal(HttpStatusCode.NotFound, hidden.StatusCode);
        Assert.Equal("no-store", Header(hidden, "Cache-Control"));
        using var hiddenWebp = await http.SendAsync(Get(image, "webp-800", ifNoneMatch: $"\"{image}-webp-800\""), TestContext.Current.CancellationToken);
        Assert.Equal((HttpStatusCode.NotFound, "no-store"), (hiddenWebp.StatusCode, Header(hiddenWebp, "Cache-Control")));
    }

    [Fact]
    public async Task draft_photographs_are_private_to_catalog_readers()
    {
        await using var host = await CatalogHost.StartAsync(listen: true);
        using var http = new HttpClient(new HttpClientHandler { UseCookies = false }) { BaseAddress = host.HttpAddress };
        var product = await host.CreateAsync("draft-photo");
        var draft = await host.UploadAsync(product, "");
        var image = draft.Images[0].Id;
        var reader = await host.StaffAsync("catalog.reader", CatalogPermissions.ProductsRead);
        var nobody = await host.StaffAsync("no.access");
        string Browser(Actor actor) => host.Sessions.Issue(actor.PrincipalIdOrNull!.Value).Value;

        // Unknown and hidden images look the same.
        foreach (var request in new[]
        {
            Get(image, "display"),
            Get(image, "display", cookie: Browser(nobody)),
            Get(image, "webp-480"),
            Get(image, "webp-480", cookie: Browser(nobody)),
            Get(image, "display", cookie: "not-a-session-token"),
            Get(UuidV7.New(), "display", cookie: Browser(reader)),
        })
        {
            using var response = await http.SendAsync(request, TestContext.Current.CancellationToken);
            Assert.Equal(HttpStatusCode.NotFound, response.StatusCode);
            Assert.Equal("no-store", Header(response, "Cache-Control"));
            Assert.Null(Header(response, "ETag"));
        }
        using (var invalid = await http.SendAsync(new HttpRequestMessage(HttpMethod.Get, new Uri("/media/catalog/not-a-uuid/display", UriKind.Relative)), TestContext.Current.CancellationToken))
        {
            Assert.Equal(HttpStatusCode.NotFound, invalid.StatusCode);
            Assert.Equal("no-store", Header(invalid, "Cache-Control"));
        }

        using var staff = await http.SendAsync(Get(image, "display", cookie: Browser(reader)), TestContext.Current.CancellationToken);
        Assert.Equal(HttpStatusCode.OK, staff.StatusCode);
        Assert.Equal("private, no-store", Header(staff, "Cache-Control"));
        Assert.Equal("Cookie", Header(staff, "Vary"));
        Assert.Null(Header(staff, "ETag"));
        Assert.Equal("nosniff", Header(staff, "X-Content-Type-Options"));
        Assert.Equal("default-src 'none'; sandbox", Header(staff, "Content-Security-Policy"));
        Assert.Equal("image/jpeg", Header(staff, "Content-Type"));
        using var webp = await http.SendAsync(Get(image, "webp-480", cookie: Browser(reader)), TestContext.Current.CancellationToken);
        Assert.Equal((HttpStatusCode.OK, "private, no-store", "image/webp"), (webp.StatusCode, Header(webp, "Cache-Control"), Header(webp, "Content-Type")));
        // A private response is never revalidated into a 304.
        using var conditional = await http.SendAsync(Get(image, "display", cookie: Browser(reader), ifNoneMatch: "*"), TestContext.Current.CancellationToken);
        Assert.Equal(HttpStatusCode.OK, conditional.StatusCode);
    }

    [Fact]
    public async Task unknown_variants_are_plain_not_found()
    {
        await using var host = await CatalogHost.StartAsync(listen: true);
        using var http = new HttpClient { BaseAddress = host.HttpAddress };
        using var response = await http.SendAsync(Get(UuidV7.New(), "original"), TestContext.Current.CancellationToken);
        Assert.Equal(HttpStatusCode.NotFound, response.StatusCode);
        Assert.Null(Header(response, "Cache-Control"));
        Assert.Null(Header(response, "X-Content-Type-Options"));
    }

    [Fact]
    public async Task failures_are_unavailable_and_never_stored()
    {
        // Storage down: the access check passes and the object cannot be read.
        await using (var host = await CatalogHost.StartAsync(listen: true, services: s => s.Replace(ServiceDescriptor.Singleton<IMediaStore, FailingReads>())))
        {
            using var http = new HttpClient { BaseAddress = host.HttpAddress };
            var product = await host.CreateAsync("storage-down");
            var image = UuidV7.New();
            var keys = ImageKeys.For(product.Id, image);
            await host.ExecuteAsync("""
                INSERT INTO catalog_product_images (id, product_id, position, alt_text, width, height, source_bytes, source_sha256,
                    display_key, thumbnail_key, created_at, created_by)
                VALUES ($1, $2, 0, '', 1600, 1200, 10, decode(repeat('00', 32), 'hex'), $3, $4, now(), $5)
                """, image, product.Id, keys.Display, keys.Thumbnail, host.AdminId.Value);
            await host.ExecuteAsync("UPDATE catalog_products SET status = 'published', published_at = now() WHERE id = $1", product.Id);
            using var response = await http.SendAsync(Get(image, "display"), TestContext.Current.CancellationToken);
            Assert.Equal(HttpStatusCode.ServiceUnavailable, response.StatusCode);
            Assert.Equal("no-store", Header(response, "Cache-Control"));
            Assert.Null(Header(response, "ETag"));
        }
        // Database down.
        await using (var host = await CatalogHost.StartAsync(listen: true, services: CatalogHost.WithoutDatabase))
        {
            using var http = new HttpClient { BaseAddress = host.HttpAddress };
            using var response = await http.SendAsync(Get(UuidV7.New(), "display"), TestContext.Current.CancellationToken);
            Assert.Equal(HttpStatusCode.ServiceUnavailable, response.StatusCode);
            Assert.Equal("no-store", Header(response, "Cache-Control"));
        }
    }

    [Fact]
    public async Task media_access_is_decided_by_status_and_permission()
    {
        await using var host = await CatalogHost.StartAsync();
        var product = await host.CreateAsync("access");
        var draft = await host.UploadAsync(product, "");
        var image = draft.Images[0].Id;
        var access = await host.SendAsync<MediaAccess?>(new GetMediaAccess(image, MediaVariant.Thumbnail), host.Admin);
        Assert.Equal(new MediaAccess(ImageKeys.For(product.Id, image).Thumbnail, Public: false), access);
        Assert.Null(await host.SendAsync<MediaAccess?>(new GetMediaAccess(image, MediaVariant.Display), Actor.Service(PrincipalId.Generate())));
        await host.TransitionAsync(draft, Transition.Publish);
        Assert.Equal(new MediaAccess(ImageKeys.For(product.Id, image).Display, Public: true),
            await host.SendAsync<MediaAccess?>(new GetMediaAccess(image, MediaVariant.Display), Actor.Anonymous));
    }

    private sealed class FailingReads : IMediaStore
    {
        public Task PutAsync(string key, byte[] bytes, CancellationToken cancellationToken) => throw Unavailable();

        public Task<byte[]?> GetAsync(string key, CancellationToken cancellationToken) => throw Unavailable();

        public IAsyncEnumerable<StoredObject> ListAsync(CancellationToken cancellationToken) => throw Unavailable();

        public Task DeleteQuietlyAsync(IReadOnlyCollection<string> keys, CancellationToken cancellationToken) => Task.CompletedTask;

        private static VietstarException Unavailable() => new(ErrorCode.Infrastructure);
    }
}
