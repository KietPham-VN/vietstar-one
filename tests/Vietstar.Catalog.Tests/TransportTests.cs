using System.Net;
using Google.Protobuf;
using Grpc.Core;
using Grpc.Core.Interceptors;
using Grpc.Net.Client;
using Grpc.Net.Client.Web;
using Vietstar.Catalog.Tests.Support;
using Vietstar.Catalog.V1;
using Vietstar.Identity.Sessions;
using Vietstar.SharedKernel;
using Vietstar.Transport.Grpc;
using P = Vietstar.Catalog.Domain.CatalogPermissions;

namespace Vietstar.Catalog.Tests;

/// <summary>
/// Ports of the legacy catalog transport tests: authorization over the real gRPC-Web listener against PostgreSQL and
/// Garage, with browser sessions issued by the test session store.
/// </summary>
public sealed class TransportTests
{
    /// <summary>The server's default trusted origin (the Angular development server).</summary>
    private const string Origin = "http://localhost:4200";

    /// <summary>The session cookie and its CSRF token, as the browser application sends them.</summary>
    internal static Metadata Session(SecretToken token) => new()
    {
        { "cookie", $"{WebSecurity.SecureCookie}={token.Value}" },
        { WebSecurity.CsrfHeader, token.CsrfToken() },
    };

    internal static async Task<StatusCode> CodeAsync(Func<Task> call) => (await Assert.ThrowsAsync<RpcException>(call)).StatusCode;

    private static ProductFields Fields(string slug) => new()
    {
        Slug = slug,
        Name = "Máy xay cà phê Mahlkönig EK43",
        Brand = "Mahlkönig",
        Model = "EK43",
        Category = ProductCategory.Grinder,
        Condition = ProductCondition.Used,
        Summary = "Đã bảo dưỡng.",
        Description = "",
        PriceVnd = 45_000_000,
    };

    internal static GrpcChannel Channel(CatalogHost host) => GrpcChannel.ForAddress(host.HttpAddress!, new GrpcChannelOptions
    {
        HttpHandler = new GrpcWebHandler(GrpcWebMode.GrpcWeb, new SocketsHttpHandler { UseCookies = false }),
        HttpVersion = HttpVersion.Version11,
        MaxReceiveMessageSize = 16 * 1024 * 1024,
        MaxSendMessageSize = null,
    });

    /// <summary>Every call comes from the trusted origin, as from the browser application (the shared metadata stays unchanged).</summary>
    internal static CallInvoker Browser(GrpcChannel channel) => channel.Intercept(metadata =>
    {
        var headers = new Metadata { { "origin", Origin } };
        foreach (var entry in metadata)
        {
            headers.Add(entry);
        }
        return headers;
    });

    internal static SecretToken Token(CatalogHost host, Actor actor) => host.Sessions.Issue(actor.PrincipalIdOrNull!.Value);

    [Fact]
    public async Task catalog_permissions_are_enforced_on_every_request()
    {
        await using var host = await CatalogHost.StartAsync(listen: true);
        using var channel = Channel(host);
        var products = new ProductService.ProductServiceClient(Browser(channel));
        var publicCatalog = new PublicCatalogService.PublicCatalogServiceClient(Browser(channel));
        var admin = Session(Token(host, host.Admin));
        var writerActor = await host.StaffAsync("catalog.writer", P.ProductsRead, P.ProductsUpdate);
        var writer = Session(Token(host, writerActor));

        // Anonymous visitors read the public catalog only.
        Assert.Empty((await publicCatalog.ListPublishedProductsAsync(new ListPublishedProductsRequest(), cancellationToken: TestContext.Current.CancellationToken)).Products);
        Assert.Equal(StatusCode.Unauthenticated, await CodeAsync(async () => await products.ListProductsAsync(new ListProductsRequest(), cancellationToken: TestContext.Current.CancellationToken)));

        // The administrator creates, photographs and publishes a product.
        var created = (await products.CreateProductAsync(new CreateProductRequest { Fields = Fields("mahlkonig-ek43") }, admin, cancellationToken: TestContext.Current.CancellationToken)).Product;
        var uploaded = await products.UploadProductImageAsync(new UploadProductImageRequest
        {
            ProductId = created.Id,
            ExpectedVersion = created.Version,
            Content = ByteString.CopyFrom(TestImages.Png(400, 300)),
            AltText = "Mặt trước",
        }, admin, cancellationToken: TestContext.Current.CancellationToken);
        var draft = uploaded.Product;
        Assert.Equal(uploaded.ImageId, draft.Images[0].Id);
        Assert.Equal($"/media/catalog/{uploaded.ImageId}/display", draft.Images[0].DisplayUrl);
        Assert.Equal($"/media/catalog/{uploaded.ImageId}/thumbnail", draft.Images[0].ThumbnailUrl);
        var live = (await products.PublishProductAsync(new PublishProductRequest { ProductId = draft.Id, ExpectedVersion = draft.Version }, admin, cancellationToken: TestContext.Current.CancellationToken)).Product;
        Assert.Equal(ProductStatus.Published, live.Status);
        Assert.NotNull(live.PublishedAt);

        // Visitors find it without accents and fetch it by slug.
        var found = (await publicCatalog.ListPublishedProductsAsync(new ListPublishedProductsRequest { Search = "may xay mahlkonig" }, cancellationToken: TestContext.Current.CancellationToken)).Products;
        var summary = Assert.Single(found);
        Assert.Equal(1, summary.ImageCount);
        Assert.Equal(45_000_000, summary.PriceVnd);
        Assert.Equal(ProductCategory.Grinder, summary.Category);
        Assert.Equal("mahlkonig-ek43", (await publicCatalog.GetPublishedProductAsync(new GetPublishedProductRequest { Slug = "mahlkonig-ek43" }, cancellationToken: TestContext.Current.CancellationToken)).Product.Slug);

        // The writer may read and edit details, but not change a live product, and not manage photographs at all.
        UpdateProductRequest Update(long version) => new() { ProductId = live.Id, ExpectedVersion = version, Fields = Fields("mahlkonig-ek43") };
        using (var call = products.GetProductAsync(new GetProductRequest { ProductId = live.Id }, writer, cancellationToken: TestContext.Current.CancellationToken))
        {
            await call.ResponseAsync;
            // Staff reads include drafts; no cache may keep them.
            Assert.Equal("no-store", (await call.ResponseHeadersAsync).GetValue("cache-control"));
        }
        Assert.Equal(StatusCode.PermissionDenied, await CodeAsync(async () => await products.UpdateProductAsync(Update(live.Version), writer, cancellationToken: TestContext.Current.CancellationToken)));
        Assert.Equal(StatusCode.PermissionDenied, await CodeAsync(async () => await products.UploadProductImageAsync(new UploadProductImageRequest
        {
            ProductId = live.Id,
            ExpectedVersion = live.Version,
            Content = ByteString.CopyFrom(TestImages.Png(400, 300)),
        }, writer, cancellationToken: TestContext.Current.CancellationToken)));

        // A direct grant of catalog.products.publish allows the change; revoking it denies the very next request.
        host.Access.Grant(writerActor.PrincipalIdOrNull!.Value, P.ProductsPublish);
        var changed = (await products.UpdateProductAsync(Update(live.Version), writer, cancellationToken: TestContext.Current.CancellationToken)).Product;
        host.Access.Revoke(writerActor.PrincipalIdOrNull.Value, P.ProductsPublish);
        Assert.Equal(StatusCode.PermissionDenied, await CodeAsync(async () => await products.UpdateProductAsync(Update(changed.Version), writer, cancellationToken: TestContext.Current.CancellationToken)));

        // Archived products leave the public catalog.
        await products.ArchiveProductAsync(new ArchiveProductRequest { ProductId = changed.Id, ExpectedVersion = changed.Version }, admin, cancellationToken: TestContext.Current.CancellationToken);
        Assert.Equal(StatusCode.NotFound,
            await CodeAsync(async () => await publicCatalog.GetPublishedProductAsync(new GetPublishedProductRequest { Slug = "mahlkonig-ek43" }, cancellationToken: TestContext.Current.CancellationToken)));
    }

    /// <summary>
    /// The upload's 11 MiB limit does not apply to the rest of the service, and upload bodies need an
    /// authenticated session before they are read.
    /// </summary>
    [Fact]
    public async Task oversized_and_unauthenticated_bodies_are_refused_before_decoding()
    {
        await using var host = await CatalogHost.StartAsync(listen: true);
        using var channel = Channel(host);
        var products = new ProductService.ProductServiceClient(Browser(channel));
        var admin = Session(Token(host, host.Admin));

        // A forged token cannot send an upload body.
        Assert.Equal(StatusCode.Unauthenticated, await CodeAsync(async () => await products.UploadProductImageAsync(new UploadProductImageRequest
        {
            ProductId = "01900000-0000-7000-8000-000000000001",
            ExpectedVersion = 1,
            Content = ByteString.CopyFrom(new byte[10 * 1024 * 1024]),
        }, Session(SecretToken.Generate()), cancellationToken: TestContext.Current.CancellationToken)));

        // Other methods of the upload's service accept 256 KiB, not 11 MiB: admission refuses the body by its size
        // before anything is authenticated or decoded. Over native gRPC (HTTP/2) the refusal arrives while the client
        // is still sending; HTTP/1.1 gRPC-Web cannot read a status before its body is sent.
        using var native = GrpcChannel.ForAddress(host.GrpcAddress!);
        Assert.Equal(StatusCode.ResourceExhausted, await CodeAsync(async () => await new ProductService.ProductServiceClient(native).CreateProductAsync(new CreateProductRequest
        {
            Fields = Fields("oversized"),
            IdempotencyKey = new string('k', 300 * 1024),
        }, cancellationToken: TestContext.Current.CancellationToken)));

        // A real product with the largest text the catalog accepts still fits.
        var largest = Fields("largest");
        largest.Description = new string('a', 10_000);
        var created = (await products.CreateProductAsync(new CreateProductRequest { Fields = largest }, admin, cancellationToken: TestContext.Current.CancellationToken)).Product;
        // And an authenticated upload near the 10 MiB file limit is admitted (the catalog then rejects the bytes as
        // not an image).
        Assert.Equal(StatusCode.InvalidArgument, await CodeAsync(async () => await products.UploadProductImageAsync(new UploadProductImageRequest
        {
            ProductId = created.Id,
            ExpectedVersion = created.Version,
            Content = ByteString.CopyFrom(Enumerable.Repeat((byte)0xFF, (10 * 1024 * 1024) - 1).ToArray()),
        }, admin, cancellationToken: TestContext.Current.CancellationToken)));
        Assert.Equal(0, await host.StoredAsync());
    }

    [Fact]
    public async Task requests_are_mapped_like_the_legacy_transport()
    {
        await using var host = await CatalogHost.StartAsync(listen: true);
        using var channel = Channel(host);
        var products = new ProductService.ProductServiceClient(Browser(channel));
        var publicCatalog = new PublicCatalogService.PublicCatalogServiceClient(Browser(channel));
        var sites = new SiteSettingsService.SiteSettingsServiceClient(Browser(channel));
        var admin = Session(Token(host, host.Admin));

        // Unspecified enums in product fields are invalid; in filters they mean "any".
        var noCategory = Fields("no-category");
        noCategory.Category = ProductCategory.Unspecified;
        Assert.Equal(StatusCode.InvalidArgument,
            await CodeAsync(async () => await products.CreateProductAsync(new CreateProductRequest { Fields = noCategory }, admin, cancellationToken: TestContext.Current.CancellationToken)));
        var outOfRange = Fields("out-of-range");
        outOfRange.Condition = (ProductCondition)42;
        Assert.Equal(StatusCode.InvalidArgument,
            await CodeAsync(async () => await products.CreateProductAsync(new CreateProductRequest { Fields = outOfRange }, admin, cancellationToken: TestContext.Current.CancellationToken)));
        Assert.Equal(StatusCode.InvalidArgument,
            await CodeAsync(async () => await products.GetProductAsync(new GetProductRequest { ProductId = "not-a-uuid" }, admin, cancellationToken: TestContext.Current.CancellationToken)));

        // Idempotency keys: empty means none; the same key replays.
        var first = (await products.CreateProductAsync(new CreateProductRequest { Fields = Fields("keyed"), IdempotencyKey = "create-1" }, admin, cancellationToken: TestContext.Current.CancellationToken)).Product;
        var again = (await products.CreateProductAsync(new CreateProductRequest { Fields = Fields("keyed"), IdempotencyKey = "create-1" }, admin, cancellationToken: TestContext.Current.CancellationToken)).Product;
        Assert.Equal(first.Id, again.Id);
        Assert.Equal(StatusCode.AlreadyExists, await CodeAsync(async () => await products.CreateProductAsync(new CreateProductRequest { Fields = Fields("keyed") }, admin, cancellationToken: TestContext.Current.CancellationToken)));
        var noPrice = Fields("no-price");
        noPrice.ClearPriceVnd();
        Assert.False((await products.CreateProductAsync(new CreateProductRequest { Fields = noPrice }, admin, cancellationToken: TestContext.Current.CancellationToken)).Product.HasPriceVnd);

        // Page sizes: zero is the default (25 staff, 12 public), negative is invalid, tokens continue a listing.
        for (var i = 0; i < 26; i++)
        {
            await products.CreateProductAsync(new CreateProductRequest { Fields = Fields($"page-{i:D2}") }, admin, cancellationToken: TestContext.Current.CancellationToken);
        }
        using (var call = products.ListProductsAsync(new ListProductsRequest(), admin, cancellationToken: TestContext.Current.CancellationToken))
        {
            var page = await call.ResponseAsync;
            Assert.Equal(25, page.Products.Count);
            Assert.NotEmpty(page.NextPageToken);
            Assert.Equal("no-store", (await call.ResponseHeadersAsync).GetValue("cache-control"));
            var rest = await products.ListProductsAsync(new ListProductsRequest { PageToken = page.NextPageToken }, admin, cancellationToken: TestContext.Current.CancellationToken);
            Assert.Equal(3, rest.Products.Count);
            Assert.Empty(rest.NextPageToken);
        }
        Assert.Equal(StatusCode.InvalidArgument, await CodeAsync(async () => await products.ListProductsAsync(new ListProductsRequest { PageSize = -1 }, admin, cancellationToken: TestContext.Current.CancellationToken)));
        Assert.Equal(StatusCode.InvalidArgument,
            await CodeAsync(async () => await publicCatalog.ListPublishedProductsAsync(new ListPublishedProductsRequest { PageSize = -1 }, cancellationToken: TestContext.Current.CancellationToken)));
        Assert.Equal(StatusCode.InvalidArgument,
            await CodeAsync(async () => await products.ListProductsAsync(new ListProductsRequest { Status = (ProductStatus)9 }, admin, cancellationToken: TestContext.Current.CancellationToken)));
        Assert.Equal(28, (await products.ListProductsAsync(new ListProductsRequest { PageSize = 50, Status = ProductStatus.Draft }, admin, cancellationToken: TestContext.Current.CancellationToken)).Products.Count);

        // Site contact: public read, staff write with the site permission.
        var empty = (await publicCatalog.GetSiteContactAsync(new GetSiteContactRequest(), cancellationToken: TestContext.Current.CancellationToken)).Contact;
        Assert.Equal(0, empty.Version);
        Assert.Null(empty.UpdatedAt);
        var saved = (await sites.UpdateSiteContactAsync(new UpdateSiteContactRequest
        {
            ExpectedVersion = 0,
            CompanyName = "Vietstar",
            Phone = "+84 28 1234 5678",
            Email = "Sales@Example.vn",
        }, admin, cancellationToken: TestContext.Current.CancellationToken)).Contact;
        Assert.Equal((1L, "sales@example.vn"), (saved.Version, saved.Email));
        Assert.NotNull(saved.UpdatedAt);
        var reader = Session(Token(host, await host.StaffAsync("site.reader", P.ProductsRead)));
        Assert.Equal(StatusCode.PermissionDenied,
            await CodeAsync(async () => await sites.UpdateSiteContactAsync(new UpdateSiteContactRequest { ExpectedVersion = 1 }, reader, cancellationToken: TestContext.Current.CancellationToken)));
        Assert.Equal(StatusCode.Unauthenticated,
            await CodeAsync(async () => await sites.UpdateSiteContactAsync(new UpdateSiteContactRequest { ExpectedVersion = 1 }, cancellationToken: TestContext.Current.CancellationToken)));
    }

    /// <summary>The server-generated request ID of a reply, as the browser reads it.</summary>
    private static async Task<Guid> RequestIdAsync<T>(AsyncUnaryCall<T> call)
    {
        var id = Guid.Parse(Assert.Single((await call.ResponseHeadersAsync).GetAll("x-request-id")).Value);
        Assert.True(UuidV7.IsValid(id));
        return id;
    }

    [Fact]
    public async Task the_request_id_of_a_reply_is_the_one_in_its_audit_rows()
    {
        await using var host = await CatalogHost.StartAsync(listen: true);
        using var channel = Channel(host);
        var products = new ProductService.ProductServiceClient(Browser(channel));
        var admin = Session(Token(host, host.Admin));
        const string Audited = "SELECT count(*) FROM audit_records WHERE request_id = $1";

        using var create = products.CreateProductAsync(new CreateProductRequest { Fields = Fields("request-id") }, admin, cancellationToken: TestContext.Current.CancellationToken);
        var created = (await create).Product;
        var createId = await RequestIdAsync(create);
        Assert.Equal(1, await host.CountAsync(Audited, createId));

        // An upload is authenticated twice (admission, then the service): one request, one ID.
        using var upload = products.UploadProductImageAsync(new UploadProductImageRequest
        {
            ProductId = created.Id,
            ExpectedVersion = created.Version,
            Content = ByteString.CopyFrom(TestImages.Png(400, 300)),
        }, admin, cancellationToken: TestContext.Current.CancellationToken);
        await upload;
        var uploadId = await RequestIdAsync(upload);
        Assert.NotEqual(createId, uploadId);
        Assert.True(await host.CountAsync(Audited, uploadId) >= 1);

        // A refused call names its request too, and wrote nothing under it.
        var reader = Session(Token(host, await host.StaffAsync("request.reader", P.ProductsRead)));
        using var denied = products.CreateProductAsync(new CreateProductRequest { Fields = Fields("request-denied") }, reader, cancellationToken: TestContext.Current.CancellationToken);
        Assert.Equal(StatusCode.PermissionDenied, await CodeAsync(async () => await denied));
        var deniedId = await RequestIdAsync(denied);
        Assert.NotEqual(uploadId, deniedId);
        Assert.Equal(0, await host.CountAsync(Audited, deniedId));
    }
}
