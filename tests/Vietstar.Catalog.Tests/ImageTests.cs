using Vietstar.Catalog.Domain;
using Vietstar.Catalog.Features.ReorderProductImages;
using Vietstar.Catalog.Features.UpdateProductImage;
using Vietstar.Catalog.Media;
using Vietstar.Catalog.Tests.Support;
using Vietstar.Catalog.Views;
using Vietstar.SharedKernel;
using static Vietstar.Catalog.Tests.Support.Fixtures;

namespace Vietstar.Catalog.Tests;

/// <summary>Ports of the legacy <c>images.rs</c> PostgreSQL tests, with photographs stored in Garage.</summary>
public sealed class ImageTests
{
    /// <summary>What the fixture's 640 × 480 photograph stores: two JPEG renditions and two WebP ones.</summary>
    private const int Stored640 = 4;

    [Fact]
    public async Task images_are_ordered_captioned_and_removed_from_storage()
    {
        await using var h = await CatalogHost.StartAsync();
        var product = await h.CreateAsync("appia-life");
        var first = await h.UploadAsync(product, "Một");
        var second = await h.UploadAsync(first, "Hai");
        var (a, b) = (second.Images[0].Id, second.Images[1].Id);
        Assert.Equal([0, 1], second.Images.Select(i => i.Position));
        Assert.Equal((640, 480), (second.Images[0].Width, second.Images[0].Height));

        // Uploads that are not images are rejected and store nothing new.
        Assert.Equal(ErrorCode.InvalidInput, await CodeAsync(() => h.UploadAsync(h.Admin, product.Id, second.Version, "<svg/>"u8.ToArray())));
        Assert.Equal(2 * Stored640, await h.StoredAsync());

        var reordered = await h.SendAsync<ProductView>(new ReorderProductImages(product.Id, second.Version, [b, a]), h.Admin);
        Assert.Equal(b, reordered.Images[0].Id);
        Assert.Equal(ErrorCode.InvalidInput,
            await CodeAsync(() => h.SendAsync<ProductView>(new ReorderProductImages(product.Id, reordered.Version, [b]), h.Admin)));
        Assert.Equal(ErrorCode.InvalidInput,
            await CodeAsync(() => h.SendAsync<ProductView>(new ReorderProductImages(product.Id, reordered.Version, [b, b]), h.Admin)));

        var captioned = await h.SendAsync<ProductView>(new UpdateProductImage(product.Id, reordered.Version, a, "  Mặt bên "), h.Admin);
        Assert.Equal("Mặt bên", captioned.Images[1].AltText);
        Assert.Equal(ErrorCode.NotFound,
            await CodeAsync(() => h.SendAsync<ProductView>(new UpdateProductImage(product.Id, captioned.Version, UuidV7.New(), ""), h.Admin)));

        var published = await h.TransitionAsync(captioned, Transition.Publish);
        var keys = ImageKeys.For(product.Id, b);
        Assert.NotNull(await h.Media.GetAsync(keys.Display, TestContext.Current.CancellationToken));
        var removed = await h.DeleteImageAsync(h.Admin, product.Id, published.Version, b);
        var remaining = Assert.Single(removed.Images);
        Assert.Equal(0, remaining.Position);
        foreach (var key in keys.All())
        {
            Assert.Null(await h.Media.GetAsync(key, TestContext.Current.CancellationToken));
        }
        // A published product keeps its last photograph.
        Assert.Equal(ErrorCode.FailedPrecondition, await CodeAsync(() => h.DeleteImageAsync(h.Admin, product.Id, removed.Version, a)));

        // A replayed upload returns the first result and stores nothing more.
        var draft = await h.TransitionAsync(removed, Transition.Unpublish);
        var once = await h.UploadAsync(h.Admin, product.Id, draft.Version, TestImages.Png(), "", "upload-1");
        var again = await h.UploadAsync(h.Admin, product.Id, draft.Version, TestImages.Png(), "", "upload-1");
        Assert.Equal(once.ImageId, again.ImageId);
        Assert.Equal(2, await h.CountAsync("SELECT count(*) FROM catalog_product_images WHERE product_id = $1", product.Id));
        Assert.Equal(2 * Stored640, await h.StoredAsync());
        // The same key with another photograph is a different request.
        Assert.Equal(ErrorCode.Conflict,
            await CodeAsync(() => h.UploadAsync(h.Admin, product.Id, draft.Version, TestImages.Png(r: 200), "", "upload-1")));
        Assert.Equal(2 * Stored640, await h.StoredAsync());
        Assert.Equal(0, await h.CountAsync("SELECT count(*) FROM catalog_media_uploads"));
    }

    [Fact]
    public async Task uploads_consume_their_intent_and_rejected_uploads_store_nothing()
    {
        await using var h = await CatalogHost.StartAsync();
        var product = await h.CreateAsync("intent");
        var uploaded = await h.UploadAsync(product, "");
        Assert.Equal(0, await h.CountAsync("SELECT count(*) FROM catalog_media_uploads"));
        Assert.Equal(Stored640, await h.StoredAsync());
        // A stale version, an archived product and a missing product are all refused before any processing slot,
        // intent or object.
        Assert.Equal(ErrorCode.ConcurrencyConflict, await CodeAsync(() => h.UploadAsync(h.Admin, product.Id, product.Version, TestImages.Png())));
        var archived = await h.TransitionAsync(uploaded, Transition.Archive);
        Assert.Equal(ErrorCode.FailedPrecondition, await CodeAsync(() => h.UploadAsync(h.Admin, product.Id, archived.Version, TestImages.Png())));
        Assert.Equal(ErrorCode.NotFound, await CodeAsync(() => h.UploadAsync(h.Admin, UuidV7.New(), 1, TestImages.Png())));
        Assert.Equal(0, await h.CountAsync("SELECT count(*) FROM catalog_media_uploads"));
        Assert.Equal(Stored640, await h.StoredAsync());
    }

    [Fact]
    public async Task live_upload_intents_protect_objects_until_they_expire()
    {
        await using var h = await CatalogHost.StartAsync();
        var product = await h.CreateAsync("in-flight");
        await h.UploadAsync(product, "");
        // An upload that recorded its intent and stored its objects, but has not committed its image yet.
        var image = UuidV7.New();
        await h.ExecuteAsync("INSERT INTO catalog_media_uploads (image_id, product_id) VALUES ($1, $2)", image, product.Id);
        var keys = ImageKeys.For(product.Id, image);
        await h.Media.PutAsync(keys.Display, "x"u8.ToArray(), TestContext.Current.CancellationToken);
        await h.Media.PutAsync(keys.Thumbnail, "x"u8.ToArray(), TestContext.Current.CancellationToken);

        var report = await h.Sweep.SweepAsync(TimeSpan.Zero, TestContext.Current.CancellationToken);
        Assert.Equal((Stored640 + 2, 0, 0L), (report.Scanned, report.Deleted, report.ExpiredIntents));
        Assert.NotNull(await h.Media.GetAsync(keys.Display, TestContext.Current.CancellationToken));

        await h.ExecuteAsync("UPDATE catalog_media_uploads SET created_at = created_at - INTERVAL '2 days'");
        report = await h.Sweep.SweepAsync(TimeSpan.Zero, TestContext.Current.CancellationToken);
        Assert.Equal((Stored640 + 2, 2, 1L), (report.Scanned, report.Deleted, report.ExpiredIntents));
        Assert.Null(await h.Media.GetAsync(keys.Display, TestContext.Current.CancellationToken));
    }

    [Fact]
    public async Task a_product_holds_at_most_twelve_photographs()
    {
        await using var h = await CatalogHost.StartAsync();
        var product = await h.CreateAsync("twelve");
        for (var i = 0; i < CatalogLimits.MaxImagesPerProduct; i++)
        {
            product = await h.UploadAsync(product, $"Ảnh {i}");
        }
        Assert.Equal(12, product.Images.Count);
        Assert.Equal(ErrorCode.ResourceExhausted, await CodeAsync(() => h.UploadAsync(h.Admin, product.Id, product.Version, TestImages.Png())));
        Assert.Equal(12 * Stored640, await h.StoredAsync());
    }

    [Fact]
    public async Task stored_renditions_are_the_processed_jpegs()
    {
        await using var h = await CatalogHost.StartAsync();
        var product = await h.CreateAsync("renditions");
        var uploaded = await h.UploadAsync(h.Admin, product.Id, product.Version, TestImages.Png(2400, 1600), "Mặt trước");
        var image = Assert.Single(uploaded.Product.Images);
        Assert.Equal((1600, 1067), (image.Width, image.Height));
        var keys = ImageKeys.For(product.Id, uploaded.ImageId);
        var display = await h.Media.GetAsync(keys.Display, TestContext.Current.CancellationToken);
        var thumbnail = await h.Media.GetAsync(keys.Thumbnail, TestContext.Current.CancellationToken);
        Assert.Equal(ImageMagick.MagickFormat.Jpeg, ImageProcessor.Sniff(display!));
        Assert.Equal(ImageMagick.MagickFormat.Jpeg, ImageProcessor.Sniff(thumbnail!));
        foreach (var webp in new[] { MediaVariant.Webp480, MediaVariant.Webp800, MediaVariant.Webp1200 })
        {
            var stored = await h.Media.GetAsync(keys.Of(webp), TestContext.Current.CancellationToken);
            Assert.Equal(ImageMagick.MagickFormat.WebP, ImageProcessor.Sniff(stored!));
        }
        Assert.True(image.HasWebp);
        // The row records the source's size and digest, never its bytes.
        var digest = await h.ScalarAsync<byte[]>("SELECT source_sha256 FROM catalog_product_images WHERE id = $1", uploaded.ImageId);
        Assert.Equal(global::System.Security.Cryptography.SHA256.HashData(TestImages.Png(2400, 1600)), digest);
        Assert.Equal(keys.Display, await h.ScalarAsync<string>("SELECT display_key FROM catalog_product_images WHERE id = $1", uploaded.ImageId));
    }
}
