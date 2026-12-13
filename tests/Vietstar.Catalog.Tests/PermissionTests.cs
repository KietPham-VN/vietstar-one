using Mediator;
using Vietstar.Application;
using Vietstar.Catalog.Domain;
using Vietstar.Catalog.Features.ChangeProductStatus;
using Vietstar.Catalog.Features.CheckImageUpload;
using Vietstar.Catalog.Features.CreateProduct;
using Vietstar.Catalog.Features.DeleteProductImage;
using Vietstar.Catalog.Features.GetMediaAccess;
using Vietstar.Catalog.Features.GetProduct;
using Vietstar.Catalog.Features.GetPublishedProduct;
using Vietstar.Catalog.Features.GetSiteContact;
using Vietstar.Catalog.Features.ListProducts;
using Vietstar.Catalog.Features.ListPublishedProducts;
using Vietstar.Catalog.Features.ReorderProductImages;
using Vietstar.Catalog.Features.Sitemap;
using Vietstar.Catalog.Features.UpdateProduct;
using Vietstar.Catalog.Features.UpdateProductImage;
using Vietstar.Catalog.Features.UpdateSiteContact;
using Vietstar.Catalog.Media;
using Vietstar.Catalog.Tests.Support;
using Vietstar.Catalog.Views;
using Vietstar.SharedKernel;
using static Vietstar.Catalog.Tests.Support.Fixtures;
using P = Vietstar.Catalog.Domain.CatalogPermissions;

namespace Vietstar.Catalog.Tests;

/// <summary>Ports of the legacy <c>permissions.rs</c> tests, plus the permission each request demands.</summary>
public sealed class PermissionTests
{
    private static Task<MediaAccess?> Media(CatalogHost h, Guid image, MediaVariant variant, Actor actor) =>
        h.SendAsync<MediaAccess?>(new GetMediaAccess(image, variant), actor);

    [Fact]
    public async Task staff_operations_require_catalog_permissions()
    {
        await using var h = await CatalogHost.StartAsync();
        var product = await h.CreateAsync("eagle-one");
        var nobody = await h.StaffAsync("no.access");
        var reader = await h.StaffAsync("catalog.reader", P.ProductsRead);
        var editor = await h.StaffAsync("catalog.editor", P.ProductsRead, P.ProductsUpdate, P.PhotosManage);

        Assert.Equal(ErrorCode.Unauthenticated, await CodeAsync(() => h.SendAsync<ProductView>(new CreateProduct(Input("x-anon")), Actor.Anonymous)));
        foreach (var actor in new[] { nobody, reader, editor })
        {
            Assert.Equal(ErrorCode.PermissionDenied, await CodeAsync(() => h.SendAsync<ProductView>(new CreateProduct(Input("x-staff")), actor)));
        }
        Assert.Equal(ErrorCode.PermissionDenied, await CodeAsync(() => h.SendAsync<ProductPage>(new ListProducts(20), nobody)));
        Assert.Single((await h.SendAsync<ProductPage>(new ListProducts(20), reader)).Products);
        // Readers may not edit, and permission is checked before an upload is stored.
        Assert.Equal(ErrorCode.PermissionDenied, await CodeAsync(() => h.UploadAsync(reader, product.Id, 1, TestImages.Png())));
        Assert.Equal(0, await h.StoredAsync());
        var uploaded = await h.UploadAsync(editor, product.Id, 1, TestImages.Png(), "Ảnh chụp");
        // Editors may not publish.
        Assert.Equal(ErrorCode.PermissionDenied,
            await CodeAsync(() => h.SendAsync<ProductView>(new ChangeProductStatus(product.Id, uploaded.Product.Version, Transition.Publish), editor)));

        // Photographs of a draft are visible only to catalog readers.
        var image = uploaded.ImageId;
        foreach (var actor in new[] { Actor.Anonymous, nobody })
        {
            Assert.Null(await Media(h, image, MediaVariant.Display, actor));
        }
        var staffView = await Media(h, image, MediaVariant.Thumbnail, reader);
        Assert.NotNull(staffView);
        Assert.False(staffView.Public);
        await h.TransitionAsync(uploaded.Product, Transition.Publish);
        var published = await Media(h, image, MediaVariant.Display, Actor.Anonymous);
        Assert.NotNull(published);
        Assert.True(published.Public);
        var bytes = await h.Media.GetAsync(published.Key, TestContext.Current.CancellationToken);
        Assert.Equal([0xFF, 0xD8], bytes![..2]);
        // Access comes from the database alone, so a cache revalidation is answered without reading the object.
        await h.Media.DeleteQuietlyAsync([published.Key], TestContext.Current.CancellationToken);
        var access = await Media(h, image, MediaVariant.Display, Actor.Anonymous);
        Assert.NotNull(access);
        Assert.True(access.Public);
        Assert.Null(await h.Media.GetAsync(access.Key, TestContext.Current.CancellationToken));
    }

    [Fact]
    public async Task photographs_and_live_products_need_their_own_permissions()
    {
        await using var h = await CatalogHost.StartAsync();
        var draft = await h.CreateAsync("rocket-r58");
        var id = draft.Id;
        // Product details only: no photographs, nothing live.
        var writer = await h.StaffAsync("catalog.writer", P.ProductsRead, P.ProductsUpdate);
        var photographer = await h.StaffAsync("catalog.photographer", P.ProductsRead, P.PhotosManage);
        var publisher = await h.StaffAsync("catalog.publisher", P.ProductsRead, P.ProductsUpdate, P.PhotosManage, P.ProductsPublish);

        Assert.Equal(ErrorCode.PermissionDenied, await CodeAsync(() => h.UploadAsync(writer, id, draft.Version, TestImages.Png())));
        var edited = await h.SendAsync<ProductView>(new UpdateProduct(id, draft.Version, Input("rocket-r58")), writer);
        Assert.Equal(ErrorCode.PermissionDenied,
            await CodeAsync(() => h.SendAsync<ProductView>(new UpdateProduct(id, edited.Version, Input("rocket-r58")), photographer)));
        var uploaded = await h.UploadAsync(photographer, id, edited.Version, TestImages.Png(), "Mặt trước");
        var second = await h.UploadAsync(photographer, id, uploaded.Product.Version, TestImages.Png());
        var live = await h.TransitionAsync(second.Product, Transition.Publish);

        // A published product's content is live: changing it also needs the permission to publish, for details
        // and photographs alike.
        Assert.Equal(ErrorCode.PermissionDenied,
            await CodeAsync(() => h.SendAsync<ProductView>(new UpdateProduct(id, live.Version, Input("rocket-r58")), writer)));
        var image = second.ImageId;
        Assert.Equal(ErrorCode.PermissionDenied, await CodeAsync(() => h.UploadAsync(photographer, id, live.Version, TestImages.Png())));
        Assert.Equal(ErrorCode.PermissionDenied,
            await CodeAsync(() => h.SendAsync<ProductView>(new UpdateProductImage(id, live.Version, image, "Mặt bên"), photographer)));
        Assert.Equal(ErrorCode.PermissionDenied, await CodeAsync(() => h.DeleteImageAsync(photographer, id, live.Version, image)));
        var changed = await h.SendAsync<ProductView>(new UpdateProduct(id, live.Version, Input("rocket-r58")), publisher);
        changed = await h.DeleteImageAsync(publisher, id, changed.Version, image);
        Assert.Single(changed.Images);
        // The last photograph of a published product stays.
        Assert.Equal(ErrorCode.FailedPrecondition, await CodeAsync(() => h.DeleteImageAsync(publisher, id, changed.Version, changed.Images[0].Id)));

        // Revoking a grant takes effect on the next request.
        var drafted = await h.TransitionAsync(changed, Transition.Unpublish);
        var writerId = writer.PrincipalIdOrNull!.Value;
        h.Access.Grant(writerId, P.PhotosManage);
        var withGrant = await h.SendAsync<ProductView>(new UpdateProductImage(id, drafted.Version, drafted.Images[0].Id, "Ảnh bìa"), writer);
        h.Access.Revoke(writerId, P.PhotosManage);
        Assert.Equal(ErrorCode.PermissionDenied,
            await CodeAsync(() => h.SendAsync<ProductView>(new UpdateProductImage(id, withGrant.Version, withGrant.Images[0].Id, "Ảnh khác"), writer)));

        // Archived products and their photographs leave the website.
        var archived = await h.TransitionAsync(withGrant, Transition.Archive);
        Assert.Equal(ErrorCode.NotFound, await CodeAsync(() => h.SendAsync<ProductView>(new GetPublishedProduct("rocket-r58"), Actor.Anonymous)));
        Assert.Null(await Media(h, archived.Images[0].Id, MediaVariant.Display, Actor.Anonymous));
    }

    [Fact]
    public async Task writes_need_read_access_and_archiving_live_products_needs_publish()
    {
        await using var h = await CatalogHost.StartAsync();
        var product = await h.CreateAsync("falcon-f1");
        var id = product.Id;
        // Every staff product command returns the whole product, drafts included.
        var blind = await h.StaffAsync("catalog.blind", P.ProductsCreate, P.ProductsUpdate, P.ProductsArchive, P.PhotosManage);
        Assert.Equal(ErrorCode.PermissionDenied, await CodeAsync(() => h.SendAsync<ProductView>(new CreateProduct(Input("x-blind")), blind)));
        Assert.Equal(ErrorCode.PermissionDenied,
            await CodeAsync(() => h.SendAsync<ProductView>(new UpdateProduct(id, product.Version, Input("falcon-f1")), blind)));
        Assert.Equal(ErrorCode.PermissionDenied, await CodeAsync(() => h.UploadAsync(blind, id, product.Version, TestImages.Png())));
        Assert.Equal(ErrorCode.PermissionDenied,
            await CodeAsync(() => h.SendAsync<ProductView>(new ChangeProductStatus(id, product.Version, Transition.Archive), blind)));

        var archiver = await h.StaffAsync("catalog.archiver", P.ProductsRead, P.ProductsArchive);
        var live = await h.TransitionAsync(await h.UploadAsync(product, ""), Transition.Publish);
        // Archiving takes a live product off the website: that is publishing work.
        Assert.Equal(ErrorCode.PermissionDenied,
            await CodeAsync(() => h.SendAsync<ProductView>(new ChangeProductStatus(id, live.Version, Transition.Archive), archiver)));
        var draft = await h.TransitionAsync(live, Transition.Unpublish);
        await h.SendAsync<ProductView>(new ChangeProductStatus(id, draft.Version, Transition.Archive), archiver);
    }

    /// <summary>
    /// Each request asks for exactly the legacy permissions with the legacy lock, and nothing else; public
    /// requests ask for none. A request fails closed when the access store is unavailable.
    /// </summary>
    [Fact]
    public async Task every_request_demands_its_legacy_permissions()
    {
        await using var h = await CatalogHost.StartAsync();
        var draft = await h.CreateAsync("demands");
        var photographed = await h.UploadAsync(draft, "");
        var image = photographed.Images[0].Id;
        var version = photographed.Version;
        var cases = new (IMessage Request, (string, GrantLock)[] Expected)[]
        {
            (new CreateProduct(Input("demands-2")), [(P.ProductsCreate, GrantLock.Shared), (P.ProductsRead, GrantLock.Shared)]),
            (new UpdateProduct(draft.Id, version, Input("demands")), [(P.ProductsUpdate, GrantLock.Shared), (P.ProductsRead, GrantLock.Shared)]),
            (new UpdateProductImage(draft.Id, version + 1, image, "x"), [(P.PhotosManage, GrantLock.Shared), (P.ProductsRead, GrantLock.Shared)]),
            (new ReorderProductImages(draft.Id, version + 2, [image]), [(P.PhotosManage, GrantLock.Shared), (P.ProductsRead, GrantLock.Shared)]),
            (new ChangeProductStatus(draft.Id, version + 3, Transition.Publish), [(P.ProductsPublish, GrantLock.Shared), (P.ProductsRead, GrantLock.Shared)]),
            (new ChangeProductStatus(draft.Id, version + 4, Transition.Unpublish), [(P.ProductsPublish, GrantLock.Shared), (P.ProductsRead, GrantLock.Shared)]),
            (new ChangeProductStatus(draft.Id, version + 5, Transition.Archive), [(P.ProductsArchive, GrantLock.Shared), (P.ProductsRead, GrantLock.Shared)]),
            (new ChangeProductStatus(draft.Id, version + 6, Transition.Restore), [(P.ProductsArchive, GrantLock.Shared), (P.ProductsRead, GrantLock.Shared)]),
            (new UpdateSiteContact(0, new SiteContact()), [(P.SiteUpdate, GrantLock.Shared)]),
            (new ListProducts(10), [(P.ProductsRead, GrantLock.None)]),
            (new GetProduct(draft.Id), [(P.ProductsRead, GrantLock.None)]),
            (new CheckImageUpload(draft.Id, version + 7, CheckState: false), [(P.PhotosManage, GrantLock.None), (P.ProductsRead, GrantLock.None)]),
            (new ListPublishedProducts(12), []),
            (new GetSiteContact(), []),
            (new GetPublishedSummary(), []),
            (new GetPublishedIndex(0), []),
        };
        foreach (var (request, expected) in cases)
        {
            h.Access.ClearDemands();
            await SendAnyAsync(h, request, h.Admin);
            var demanded = h.Access.Demands.Select(d => (d.Permission, d.Lock)).ToArray();
            Assert.True(expected.SequenceEqual(demanded), $"{request.GetType().Name}: {string.Join(", ", demanded)}");
            Assert.All(h.Access.Demands, d => Assert.Equal(AccessScope.Global, d.Scope));
        }
        // Deleting an image (the product is a draft again) needs photographs and read access.
        h.Access.ClearDemands();
        var current = await h.SendAsync<ProductView>(new GetProduct(draft.Id), h.Admin);
        h.Access.ClearDemands();
        await h.SendAsync<DeletedImage>(new DeleteProductImage(draft.Id, current.Version, image), h.Admin);
        Assert.Equal([(P.PhotosManage, GrantLock.Shared), (P.ProductsRead, GrantLock.Shared)], h.Access.Demands.Select(d => (d.Permission, d.Lock)));

        var hidden = (await h.UploadAsync(await h.SendAsync<ProductView>(new GetProduct(draft.Id), h.Admin), "")).Images[0].Id;

        // Fail closed: an unavailable access store refuses every staff request.
        h.Access.Failure = ErrorCode.Infrastructure;
        Assert.Equal(ErrorCode.Infrastructure, await CodeAsync(() => h.SendAsync<ProductPage>(new ListProducts(10), h.Admin)));
        Assert.Equal(ErrorCode.Infrastructure, await CodeAsync(() => h.SendAsync<ProductView>(new CreateProduct(Input("closed")), h.Admin)));
        Assert.Equal(0, await h.CountAsync("SELECT count(*) FROM catalog_products WHERE slug = 'closed'"));
        // Public reads need no access check at all.
        await h.SendAsync<ProductPage>(new ListPublishedProducts(12), Actor.Anonymous);
        // A draft's photograph is not revealed when the check cannot run: the request fails (503 over HTTP).
        Assert.Equal(ErrorCode.Infrastructure, await CodeAsync(() => Media(h, hidden, MediaVariant.Display, h.Admin)));
    }

    [Fact]
    public async Task service_actors_and_unknown_principals_are_refused()
    {
        await using var h = await CatalogHost.StartAsync();
        Assert.Equal(ErrorCode.PermissionDenied, await CodeAsync(() => h.SendAsync<ProductPage>(new ListProducts(10), Actor.Service(PrincipalId.Generate()))));
        Assert.Equal(ErrorCode.Unauthenticated, await CodeAsync(() => h.SendAsync<ProductPage>(new ListProducts(10), Actor.Principal(PrincipalId.Generate()))));
        Assert.Equal(ErrorCode.Unauthenticated, await CodeAsync(() => h.SendAsync<ProductPage>(new ListProducts(10), Actor.Anonymous)));
    }

    private static async Task SendAnyAsync(CatalogHost h, IMessage request, Actor actor)
    {
        switch (request)
        {
            case IAppCommand<ProductView>:
                await h.SendAsync<ProductView>(request, actor);
                break;
            case IAppCommand<SiteContactView>:
                await h.SendAsync<SiteContactView>(request, actor);
                break;
            case IAppQuery<ProductPage>:
                await h.SendAsync<ProductPage>(request, actor);
                break;
            case IAppQuery<ProductView>:
                await h.SendAsync<ProductView>(request, actor);
                break;
            case IAppQuery<bool>:
                await h.SendAsync<bool>(request, actor);
                break;
            case IAppQuery<SiteContactView>:
                await h.SendAsync<SiteContactView>(request, actor);
                break;
            case IAppQuery<PublishedSummary>:
                await h.SendAsync<PublishedSummary>(request, actor);
                break;
            case IAppQuery<IReadOnlyList<PublishedEntry>>:
                await h.SendAsync<IReadOnlyList<PublishedEntry>>(request, actor);
                break;
            default:
                throw new ArgumentException(request.GetType().Name, nameof(request));
        }
    }
}
