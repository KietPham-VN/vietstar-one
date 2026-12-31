using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging.Abstractions;
using Npgsql;
using Vietstar.Catalog.Domain;
using Vietstar.Catalog.Features.GetMediaAccess;
using Vietstar.Catalog.Features.PublicRevision;
using Vietstar.Catalog.Media;
using Vietstar.Catalog.Tests.Support;
using Vietstar.Catalog.Views;

namespace Vietstar.Catalog.Tests;

/// <summary>Photographs an earlier release stored as JPEG only, against Garage.</summary>
public sealed class WebpBackfillTests
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private static readonly MediaVariant[] Webp640 = [MediaVariant.Webp480, MediaVariant.Webp800];

    /// <summary>What the earlier release left behind: the row without the mark and no WebP object.</summary>
    private static async Task<ImageKeys> AsStoredEarlierAsync(CatalogHost h, ProductView product, int image)
    {
        var id = product.Images[image].Id;
        var keys = ImageKeys.For(product.Id, id);
        await h.Media.DeleteQuietlyAsync([.. Webp640.Select(keys.Of)], Ct);
        await h.ExecuteAsync("UPDATE catalog_product_images SET has_webp = FALSE WHERE id = $1", id);
        return keys;
    }

    private static Task<MediaAccess?> AccessAsync(CatalogHost h, Guid image) =>
        h.SendAsync<MediaAccess?>(new GetMediaAccess(image, MediaVariant.Webp480), h.Admin);

    [Fact]
    public async Task photographs_without_webp_get_it_once_and_nothing_else_changes()
    {
        await using var h = await CatalogHost.StartAsync();
        var product = await h.TransitionAsync(await h.UploadAsync(await h.UploadAsync(await h.CreateAsync("older"), "Một"), "Hai"), Transition.Publish);
        var (older, newer) = (product.Images[0].Id, product.Images[1].Id);
        var keys = await AsStoredEarlierAsync(h, product, 0);
        var display = await h.Media.GetAsync(keys.Display, Ct);
        Assert.Null(await AccessAsync(h, older));
        Assert.NotNull(await AccessAsync(h, newer));

        var revision = await h.SendAsync<string>(new GetPublicRevision(), h.Admin);

        var backfill = h.Services.GetRequiredService<WebpBackfill>();
        Assert.Equal(1, await backfill.RunAsync(Ct));
        foreach (var variant in Webp640)
        {
            Assert.Equal(ImageMagick.MagickFormat.WebP, ImageProcessor.Sniff((await h.Media.GetAsync(keys.Of(variant), Ct))!));
        }
        Assert.Equal(keys.Of(MediaVariant.Webp480), (await AccessAsync(h, older))!.Key);
        Assert.Equal(display, await h.Media.GetAsync(keys.Display, Ct));
        Assert.Equal(8, await h.StoredAsync());
        Assert.Equal(product.Version, await h.ScalarAsync<long>("SELECT version FROM catalog_products WHERE id = $1", product.Id));

        // The website's cached pages still name the JPEGs: the new revision has them rendered again.
        Assert.NotEqual(revision, await h.SendAsync<string>(new GetPublicRevision(), h.Admin));

        Assert.Equal(0, await backfill.RunAsync(Ct));
        // Its objects belong to the photograph: the sweep keeps them.
        Assert.Equal(0, (await h.Sweep.SweepAsync(TimeSpan.Zero, Ct)).Deleted);
    }

    [Fact]
    public async Task a_photograph_that_cannot_be_read_keeps_its_jpegs_and_holds_up_no_other()
    {
        await using var h = await CatalogHost.StartAsync();
        var product = await h.CreateAsync("damaged");
        foreach (var alt in new[] { "Mất", "Hỏng", "Tốt" })
        {
            product = await h.UploadAsync(product, alt);
        }
        var missing = await AsStoredEarlierAsync(h, product, 0);
        var damaged = await AsStoredEarlierAsync(h, product, 1);
        await AsStoredEarlierAsync(h, product, 2);
        await h.Media.DeleteQuietlyAsync([missing.Display], Ct);
        await h.Media.PutAsync(damaged.Display, "x"u8.ToArray(), Ct);

        Assert.Equal(1, await h.Services.GetRequiredService<WebpBackfill>().RunAsync(Ct));
        Assert.Equal(2, await h.CountAsync("SELECT count(*) FROM catalog_product_images WHERE NOT has_webp"));
        Assert.NotNull(await AccessAsync(h, product.Images[2].Id));
        Assert.Null(await AccessAsync(h, product.Images[1].Id));
    }

    [Fact]
    public async Task a_photograph_deleted_meanwhile_leaves_nothing_behind()
    {
        await using var h = await CatalogHost.StartAsync();
        var product = await h.UploadAsync(await h.CreateAsync("deleted"), "Ảnh");
        var keys = await AsStoredEarlierAsync(h, product, 0);
        var store = new DeletesOnFirstPut(h.Media, async () =>
        {
            await h.ExecuteAsync("DELETE FROM catalog_product_images WHERE id = $1", product.Images[0].Id);
            await h.Media.DeleteQuietlyAsync([.. keys.All()], Ct);
        });
        var backfill = new WebpBackfill(
            h.Services.GetRequiredService<NpgsqlDataSource>(), store, h.Services.GetRequiredService<ImageJobs>(), NullLogger<WebpBackfill>.Instance);

        Assert.Equal(0, await backfill.RunAsync(Ct));
        Assert.Equal(0, await h.StoredAsync());
    }

    /// <summary>Staff delete the photograph just before its first WebP rendition is stored.</summary>
    private sealed class DeletesOnFirstPut(IMediaStore store, Func<Task> delete) : IMediaStore
    {
        private Func<Task>? pending = delete;

        public async Task PutAsync(string key, byte[] bytes, CancellationToken cancellationToken)
        {
            if (Interlocked.Exchange(ref pending, null) is { } first)
            {
                await first();
            }
            await store.PutAsync(key, bytes, cancellationToken);
        }

        public Task<byte[]?> GetAsync(string key, CancellationToken cancellationToken) => store.GetAsync(key, cancellationToken);

        public IAsyncEnumerable<StoredObject> ListAsync(CancellationToken cancellationToken) => store.ListAsync(cancellationToken);

        public Task DeleteQuietlyAsync(IReadOnlyCollection<string> keys, CancellationToken cancellationToken) =>
            store.DeleteQuietlyAsync(keys, cancellationToken);
    }
}
