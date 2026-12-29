using System.Diagnostics;
using Microsoft.AspNetCore.Builder;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Logging.Abstractions;
using Vietstar.Catalog.Media;
using Vietstar.SharedKernel;

namespace Vietstar.Catalog.Tests;

/// <summary>The storage client against a store that fails, counted where the requests arrive.</summary>
public sealed class MediaStoreFailureTests
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task A_failing_store_is_asked_three_times_and_then_reported(bool silent)
    {
        var requests = 0;
        var builder = WebApplication.CreateSlimBuilder();
        builder.Logging.ClearProviders();
        await using var store = builder.Build();
        store.Urls.Add("http://127.0.0.1:0");
        store.Run(async http =>
        {
            Interlocked.Increment(ref requests);
            // The object may be stored by now; the client only learns that no answer came.
            await http.Request.Body.CopyToAsync(Stream.Null, Ct);
            if (silent)
            {
                await Task.Delay(Timeout.Infinite, http.RequestAborted).ContinueWith(static _ => { }, TaskScheduler.Default);
            }
            http.Response.StatusCode = 503;
        });
        await store.StartAsync(Ct);
        var settings = new S3Settings(new Uri(store.Urls.Single()), "garage", "bucket", "key", "secret") { AttemptTimeout = TimeSpan.FromMilliseconds(500) };
        using var client = new S3MediaStore(settings, NullLogger<S3MediaStore>.Instance);

        var started = Stopwatch.GetTimestamp();
        var error = await Assert.ThrowsAsync<VietstarException>(() => client.PutAsync("catalog/object", new byte[1024], Ct));

        Assert.Equal((ErrorCode.Infrastructure, 1 + S3Settings.Retries), (error.Code, requests));
        Assert.InRange(Stopwatch.GetElapsedTime(started), TimeSpan.Zero, TimeSpan.FromSeconds(10));
    }

    [Fact]
    public void An_upload_ends_before_the_browser_gives_up()
    {
        var attempts = (1 + S3Settings.Retries) * new S3Settings(new Uri("http://127.0.0.1"), "r", "b", "k", "s").AttemptTimeout;
        // The first put can succeed late and the second fail; then both renditions are removed. 20 seconds of the
        // web application's UPLOAD_TIMEOUT_MS are left for the picture, the pauses between attempts and the database.
        Assert.True(4 * attempts <= TimeSpan.FromSeconds(120 - 20));
    }
}
