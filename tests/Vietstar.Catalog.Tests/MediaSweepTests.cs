using Microsoft.Extensions.DependencyInjection;
using Npgsql;
using Vietstar.Catalog.Features.GetMediaAccess;
using Vietstar.Catalog.Media;
using Vietstar.Catalog.Tests.Support;
using Vietstar.SharedKernel;
using static Vietstar.Catalog.Tests.Support.Fixtures;

namespace Vietstar.Catalog.Tests;

/// <summary>Ports of the legacy <c>media_sweep.rs</c> tests, against Garage.</summary>
public sealed class MediaSweepTests
{
    [Fact]
    public async Task the_media_sweep_removes_only_unreferenced_objects()
    {
        await using var h = await CatalogHost.StartAsync();
        var product = await h.CreateAsync("sweep");
        var kept = await h.UploadAsync(product, "");
        var orphan = ImageKeys.For(product.Id, UuidV7.New());
        await h.Media.PutAsync(orphan.Display, "x"u8.ToArray(), TestContext.Current.CancellationToken);
        await h.Media.PutAsync(orphan.Thumbnail, "x"u8.ToArray(), TestContext.Current.CancellationToken);
        // Keys outside the catalog layout are never touched.
        using (var client = h.Garage.Client())
        {
            await client.PutObjectAsync(new Amazon.S3.Model.PutObjectRequest
            {
                BucketName = h.Bucket,
                Key = $"catalog/products/{product.Id}/notes.txt",
                ContentBody = "x",
                UseChunkEncoding = false,
            }, TestContext.Current.CancellationToken);
        }

        // Within the grace period nothing is removed: an upload may be in flight.
        var report = await h.Sweep.SweepAsync(MediaSweep.OrphanGrace, TestContext.Current.CancellationToken);
        Assert.Equal((4, 0), (report.Scanned, report.Deleted));
        report = await h.Sweep.SweepAsync(TimeSpan.Zero, TestContext.Current.CancellationToken);
        Assert.Equal((4, 2), (report.Scanned, report.Deleted));
        Assert.False(report.Limited);
        Assert.Null(await h.Media.GetAsync(orphan.Display, TestContext.Current.CancellationToken));
        var access = await h.SendAsync<MediaAccess?>(new GetMediaAccess(kept.Images[0].Id, MediaVariant.Display), h.Admin);
        Assert.NotNull(await h.Media.GetAsync(access!.Key, TestContext.Current.CancellationToken));
        Assert.NotNull(await h.Media.GetAsync($"catalog/products/{product.Id}/notes.txt", TestContext.Current.CancellationToken));
    }

    [Fact]
    public async Task the_sweep_refuses_a_database_that_records_no_photograph()
    {
        await using var h = await CatalogHost.StartAsync();
        // Storage holds renditions this (fresh, restored or mistaken) database knows nothing about.
        var keys = ImageKeys.For(UuidV7.New(), UuidV7.New());
        await h.Media.PutAsync(keys.Display, "x"u8.ToArray(), TestContext.Current.CancellationToken);
        Assert.Equal(ErrorCode.FailedPrecondition, await CodeAsync(() => h.Sweep.SweepAsync(TimeSpan.Zero, TestContext.Current.CancellationToken)));
        Assert.NotNull(await h.Media.GetAsync(keys.Display, TestContext.Current.CancellationToken));
    }

    [Fact]
    public async Task only_one_media_sweep_runs_at_a_time()
    {
        await using var h = await CatalogHost.StartAsync();
        await using var other = new NpgsqlConnection(h.Database.ConnectionString);
        await other.OpenAsync(TestContext.Current.CancellationToken);
        await using (var take = new NpgsqlCommand("SELECT pg_advisory_lock($1)", other))
        {
            take.Parameters.AddWithValue(MediaSweep.LockKey);
            await take.ExecuteNonQueryAsync(TestContext.Current.CancellationToken);
        }
        Assert.True((await h.Sweep.SweepAsync(TimeSpan.Zero, TestContext.Current.CancellationToken)).Skipped);
        await using (var release = new NpgsqlCommand("SELECT pg_advisory_unlock($1)", other))
        {
            release.Parameters.AddWithValue(MediaSweep.LockKey);
            await release.ExecuteNonQueryAsync(TestContext.Current.CancellationToken);
        }
        Assert.False((await h.Sweep.SweepAsync(TimeSpan.Zero, TestContext.Current.CancellationToken)).Skipped);
        Assert.Equal(0x5653_4d45_4449_4131L, MediaSweep.LockKey);
    }

    [Fact]
    public async Task a_sweep_deletes_a_bounded_batch_and_finishes_later()
    {
        await using var h = await CatalogHost.StartAsync();
        var product = await h.CreateAsync("backlog");
        await h.UploadAsync(product, "");
        // 1,001 orphaned renditions across more than one listing page.
        var put = Enumerable.Range(0, MediaSweep.MaxDeletions + 1).Select(i =>
            h.Media.PutAsync(ImageKeys.For(product.Id, UuidV7.New()).Display, [(byte)i], TestContext.Current.CancellationToken));
        foreach (var batch in put.Chunk(50))
        {
            await Task.WhenAll(batch);
        }
        var report = await h.Sweep.SweepAsync(TimeSpan.Zero, TestContext.Current.CancellationToken);
        Assert.True(report.Limited);
        Assert.Equal(MediaSweep.MaxDeletions, report.Deleted);
        report = await h.Sweep.SweepAsync(TimeSpan.Zero, TestContext.Current.CancellationToken);
        Assert.False(report.Limited);
        Assert.Equal((3, 1), (report.Scanned, report.Deleted));
        Assert.Equal(2, await h.StoredAsync());
    }

    [Fact]
    public void the_sweep_runs_five_minutes_after_start_and_then_every_six_hours()
    {
        Assert.Equal(TimeSpan.FromMinutes(5), MediaSweepService.FirstRun);
        Assert.Equal(TimeSpan.FromHours(6), MediaSweepService.Interval);
        Assert.Equal(TimeSpan.FromHours(1), MediaSweep.OrphanGrace);
        Assert.Equal(TimeSpan.FromHours(24), MediaSweep.UploadIntentTtl);
    }

    [Fact]
    public async Task the_sweep_service_runs_only_where_enabled()
    {
        await using (var disabled = await CatalogHost.StartAsync())
        {
            Assert.DoesNotContain(disabled.Services.GetServices<Microsoft.Extensions.Hosting.IHostedService>(), s => s is MediaSweepService);
        }
        using var environment = await CatalogHost.LockEnvironmentAsync();
        Environment.SetEnvironmentVariable("VIETSTAR_S3_ENDPOINT", "http://127.0.0.1:3900");
        Environment.SetEnvironmentVariable("VIETSTAR_S3_BUCKET", "b");
        Environment.SetEnvironmentVariable("VIETSTAR_S3_ACCESS_KEY_ID", "k");
        Environment.SetEnvironmentVariable("VIETSTAR_S3_SECRET_ACCESS_KEY", "s");
        Environment.SetEnvironmentVariable("VIETSTAR_MEDIA_SWEEP", "1");
        Assert.True(CatalogSettings.FromEnvironment().MediaSweep);
        Environment.SetEnvironmentVariable("VIETSTAR_MEDIA_SWEEP", "yes");
        Assert.Throws<InvalidOperationException>(CatalogSettings.FromEnvironment);
        Environment.SetEnvironmentVariable("VIETSTAR_MEDIA_SWEEP", null);
        Environment.SetEnvironmentVariable("VIETSTAR_S3_BUCKET", null);
        var missing = Assert.Throws<InvalidOperationException>(CatalogSettings.FromEnvironment);
        Assert.Contains("VIETSTAR_S3_BUCKET is required", missing.Message, StringComparison.Ordinal);
    }
}
