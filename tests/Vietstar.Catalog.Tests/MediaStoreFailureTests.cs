using System.Diagnostics;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Logging.Abstractions;
using Vietstar.Catalog.Media;
using Vietstar.SharedKernel;

namespace Vietstar.Catalog.Tests;

/// <summary>The storage client against a store that fails, counted where the requests arrive.</summary>
public sealed class MediaStoreFailureTests
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    [Fact]
    public async Task A_failing_store_is_asked_three_times_and_then_reported()
    {
        await using var store = await StoreAsync(static http =>
        {
            http.Response.StatusCode = 503;
            return Task.CompletedTask;
        });
        using var client = Client(store);

        var error = await Assert.ThrowsAsync<VietstarException>(() => client.PutAsync("catalog/object", new byte[1024], Ct));

        Assert.Equal((ErrorCode.Infrastructure, 1 + S3Settings.Retries), (error.Code, store.Requests));
    }

    [Theory]
    [InlineData(200, 60_000)]
    [InlineData(60_000, 700)]
    public async Task A_silent_store_is_given_up_after_the_attempts_or_the_time_of_a_call(int attempt, int call)
    {
        await using var store = await StoreAsync(static http =>
            // The object may be stored by now; the client only learns that no answer came.
            Task.Delay(Timeout.Infinite, http.RequestAborted).ContinueWith(static _ => { }, TaskScheduler.Default));
        using var client = Client(store, TimeSpan.FromMilliseconds(attempt), TimeSpan.FromMilliseconds(call));

        var started = Stopwatch.GetTimestamp();
        var error = await Assert.ThrowsAsync<VietstarException>(() => client.PutAsync("catalog/object", new byte[1024], Ct));
        await client.DeleteQuietlyAsync(["catalog/object"], Ct);

        Assert.Equal(ErrorCode.Infrastructure, error.Code);
        Assert.InRange(Stopwatch.GetElapsedTime(started), TimeSpan.Zero, TimeSpan.FromSeconds(30));
    }

    [Fact]
    public async Task A_caller_that_gives_up_is_not_told_of_a_store_that_fails()
    {
        await using var store = await StoreAsync(static http =>
            Task.Delay(Timeout.Infinite, http.RequestAborted).ContinueWith(static _ => { }, TaskScheduler.Default));
        using var client = Client(store);
        using var caller = CancellationTokenSource.CreateLinkedTokenSource(Ct);
        caller.CancelAfter(TimeSpan.FromMilliseconds(200));

        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => client.PutAsync("catalog/object", new byte[1024], caller.Token));
    }

    [Fact]
    public void An_upload_ends_before_the_browser_gives_up()
    {
        var settings = new S3Settings(new Uri("http://127.0.0.1"), "r", "b", "k", "s");
        // Every attempt fits. The puts run side by side, and when one fails late the deletes run side by side after them.
        // 20 seconds of the web application's UPLOAD_TIMEOUT_MS are left for the picture and the database.
        Assert.True((1 + S3Settings.Retries) * settings.AttemptTimeout < settings.CallTimeout);
        Assert.True(2 * settings.CallTimeout <= TimeSpan.FromSeconds(120 - 20));
    }

    private static S3MediaStore Client(Store store, TimeSpan? attempt = null, TimeSpan? call = null)
    {
        var settings = new S3Settings(store.Endpoint, "garage", "bucket", "key", "secret");
        return new S3MediaStore(
            settings with { AttemptTimeout = attempt ?? settings.AttemptTimeout, CallTimeout = call ?? settings.CallTimeout },
            NullLogger<S3MediaStore>.Instance);
    }

    private static async Task<Store> StoreAsync(RequestDelegate answer)
    {
        var builder = WebApplication.CreateSlimBuilder();
        builder.Logging.ClearProviders();
        var store = new Store(builder.Build(), answer);
        await store.StartAsync(Ct);
        return store;
    }

    private sealed class Store : IAsyncDisposable
    {
        private readonly WebApplication _app;
        private int _requests;

        public Store(WebApplication app, RequestDelegate answer)
        {
            _app = app;
            _app.Urls.Add("http://127.0.0.1:0");
            _app.Run(async http =>
            {
                Interlocked.Increment(ref _requests);
                await http.Request.Body.CopyToAsync(Stream.Null, http.RequestAborted);
                await answer(http);
            });
        }

        public int Requests => Volatile.Read(ref _requests);

        public Uri Endpoint => new(_app.Urls.Single());

        public Task StartAsync(CancellationToken cancellationToken) => _app.StartAsync(cancellationToken);

        public ValueTask DisposeAsync() => _app.DisposeAsync();
    }
}
