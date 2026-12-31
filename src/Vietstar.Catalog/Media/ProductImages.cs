using Mediator;
using Microsoft.Extensions.Logging;
using Npgsql;
using Vietstar.Catalog.Domain;
using Vietstar.Catalog.Features.AddProductImage;
using Vietstar.Catalog.Features.CheckImageUpload;
using Vietstar.Catalog.Features.DeleteProductImage;
using Vietstar.Catalog.Views;
using Vietstar.Database;
using Vietstar.SharedKernel;

namespace Vietstar.Catalog.Media;

/// <summary>How many uploads are decoded at once and how long an upload waits for a slot (legacy <c>CatalogConfig</c>).</summary>
public sealed record ImageJobOptions
{
    /// <summary>Each job can hold a few hundred MiB while it runs; further uploads wait their turn.</summary>
    public int Jobs { get; init; } = 2;

    /// <summary>How long an upload waits for a processing slot before it is refused as busy.</summary>
    public TimeSpan QueueWait { get; init; } = TimeSpan.FromSeconds(30);
}

/// <summary>
/// Photograph operations with external effects, in the legacy order. An upload is checked (permissions and the
/// product's state) before any processing or storage work, decoded and re-encoded off the request thread in a
/// bounded number of slots, records an upload intent, stores the renditions and then records the image with
/// <see cref="AddProductImage"/>, which consumes the intent in the same transaction. Objects are removed again only
/// when the image is known not to be recorded; after an ambiguous failure (the commit's outcome unknown) they stay
/// with their intent and the sweep resolves them once it expires. Deleting an image removes its row first and its
/// objects after the commit.
/// </summary>
public sealed partial class ProductImages(
    ISender sender, IMediaStore media, UploadIntents intents, ImageJobs jobs, ILogger<ProductImages> logger)
{
    public async Task<UploadedImage> UploadAsync(
        Guid productId, long expectedVersion, ReadOnlyMemory<byte> source, string altText, string? idempotencyKey, CancellationToken cancellationToken)
    {
        var alt = AltText.Parse(altText ?? string.Empty);
        if (source.Length == 0 || source.Length > ImageProcessor.MaxUploadBytes)
        {
            throw new VietstarException(ErrorCode.InvalidInput);
        }
        var key = string.IsNullOrEmpty(idempotencyKey) ? null : idempotencyKey;
        await sender.Send(new CheckImageUpload(productId, expectedVersion, CheckState: key is null), cancellationToken).ConfigureAwait(false);
        var processed = await jobs.RunAsync(() => ImageProcessor.Process(source)).ConfigureAwait(false);
        var image = UuidV7.New();
        var keys = ImageKeys.For(productId, image);
        (string Key, byte[] Bytes)[] objects =
        [
            (keys.Display, processed.Display),
            (keys.Thumbnail, processed.Thumbnail),
            .. processed.Webp.Select(webp => (keys.Of(webp.Variant), webp.Bytes)),
        ];
        string[] stored = [.. objects.Select(static o => o.Key)];
        // Committed before any object exists: the sweep never deletes the objects of an upload whose intent is live.
        await intents.RecordAsync(image, productId, cancellationToken).ConfigureAwait(false);
        try
        {
            // Ends when every put has ended, also after a failure: none can store its object after the deletes below.
            await Task.WhenAll(objects.Select(o => media.PutAsync(o.Key, o.Bytes, cancellationToken))).ConfigureAwait(false);
        }
        catch (Exception)
        {
            await DiscardAsync(image, stored).ConfigureAwait(false);
            throw;
        }
        var command = new AddProductImage(
            productId, expectedVersion, image, keys, alt, processed.Width, processed.Height, processed.SourceBytes, processed.SourceSha256, key);
        try
        {
            var uploaded = await sender.Send(command, cancellationToken).ConfigureAwait(false);
            if (uploaded.ImageId != image)
            {
                // A replay of an earlier upload: this call's objects are not referenced.
                await DiscardAsync(image, stored).ConfigureAwait(false);
            }
            return uploaded;
        }
        catch (VietstarException error) when (error.Code is ErrorCode.Infrastructure or ErrorCode.Internal)
        {
            // The commit may have succeeded with its acknowledgement lost.
            LogAmbiguous(logger, image);
            throw;
        }
        catch (Exception)
        {
            // Rejected before commit.
            await DiscardAsync(image, stored).ConfigureAwait(false);
            throw;
        }
    }

    /// <summary>Deletes an image's row, then (after the commit) its objects.</summary>
    public async Task<ProductView> DeleteAsync(Guid productId, long expectedVersion, Guid imageId, CancellationToken cancellationToken)
    {
        var deleted = await sender.Send(new DeleteProductImage(productId, expectedVersion, imageId), cancellationToken).ConfigureAwait(false);
        await RemoveAsync(deleted.Keys.All()).ConfigureAwait(false);
        return deleted.Product;
    }

    /// <summary>Removes an upload's objects and intent once the image is confirmed absent; otherwise everything stays for the sweep.</summary>
    private async Task DiscardAsync(Guid image, IReadOnlyCollection<string> keys)
    {
        bool recorded;
        try
        {
            recorded = await intents.IsRecordedAsync(image, CancellationToken.None).ConfigureAwait(false);
        }
        catch (Exception error) when (DatabaseErrors.IsDatabaseFailure(error) || error is NpgsqlException)
        {
            LogOutcomeUnknown(logger, image, DatabaseErrors.Postgres(error)?.SqlState);
            return;
        }
        if (recorded)
        {
            return;
        }
        await RemoveAsync(keys).ConfigureAwait(false);
        try
        {
            await intents.ForgetAsync(image, CancellationToken.None).ConfigureAwait(false);
        }
        catch (Exception error) when (DatabaseErrors.IsDatabaseFailure(error) || error is NpgsqlException)
        {
            LogIntentLeft(logger, image, DatabaseErrors.Postgres(error)?.SqlState);
        }
    }

    /// <summary>One image's objects, side by side: one after the other would take too long when the store is silent.</summary>
    private Task RemoveAsync(IReadOnlyCollection<string> keys) =>
        Task.WhenAll(keys.Select(key => media.DeleteQuietlyAsync([key], CancellationToken.None)));

    [LoggerMessage(Level = LogLevel.Warning, Message = "photograph upload {Image} ended ambiguously; the sweep resolves its objects")]
    private static partial void LogAmbiguous(ILogger logger, Guid image);

    [LoggerMessage(Level = LogLevel.Warning, Message = "upload {Image} outcome unknown (sqlstate {SqlState}); objects left for the sweep")]
    private static partial void LogOutcomeUnknown(ILogger logger, Guid image, string? sqlState);

    [LoggerMessage(Level = LogLevel.Warning, Message = "upload {Image} intent left for the sweep (sqlstate {SqlState})")]
    private static partial void LogIntentLeft(ILogger logger, Guid image, string? sqlState);
}

/// <summary>
/// Bounded image processing: at most <see cref="ImageJobOptions.Jobs"/> decodes run at once; a slot stays taken
/// until its work ends even if the caller goes away; waiting longer than the queue wait is "resource exhausted".
/// </summary>
public sealed class ImageJobs(ImageJobOptions options) : IDisposable
{
    private readonly SemaphoreSlim _slots = new(Math.Max(1, options.Jobs), Math.Max(1, options.Jobs));

    public async Task<T> RunAsync<T>(Func<T> work)
    {
        if (!await _slots.WaitAsync(options.QueueWait).ConfigureAwait(false))
        {
            throw new VietstarException(ErrorCode.ResourceExhausted);
        }
        try
        {
            return await Task.Run(work).ConfigureAwait(false);
        }
        finally
        {
            _slots.Release();
        }
    }

    public void Dispose() => _slots.Dispose();
}

/// <summary>
/// Upload intents (<c>catalog_media_uploads</c>). These single statements run outside the command pipeline, as in the
/// legacy implementation: an intent must be committed before any object is written, and be removable after a
/// rejected command whose transaction already rolled back.
/// </summary>
public sealed class UploadIntents(NpgsqlDataSource dataSource)
{
    public async Task RecordAsync(Guid image, Guid product, CancellationToken cancellationToken)
    {
        await using var command = dataSource.CreateCommand("INSERT INTO catalog_media_uploads (image_id, product_id) VALUES ($1, $2)");
        command.Parameters.AddWithValue(image);
        command.Parameters.AddWithValue(product);
        try
        {
            await command.ExecuteNonQueryAsync(cancellationToken).ConfigureAwait(false);
        }
        catch (Exception error) when (DatabaseErrors.IsDatabaseFailure(error))
        {
            throw new VietstarException(ErrorCode.Infrastructure, "upload intent could not be recorded", error);
        }
    }

    public async Task<bool> IsRecordedAsync(Guid image, CancellationToken cancellationToken)
    {
        await using var command = dataSource.CreateCommand("SELECT EXISTS (SELECT 1 FROM catalog_product_images WHERE id = $1)");
        command.Parameters.AddWithValue(image);
        return (bool)(await command.ExecuteScalarAsync(cancellationToken).ConfigureAwait(false) ?? false);
    }

    public async Task ForgetAsync(Guid image, CancellationToken cancellationToken)
    {
        await using var command = dataSource.CreateCommand("DELETE FROM catalog_media_uploads WHERE image_id = $1");
        command.Parameters.AddWithValue(image);
        await command.ExecuteNonQueryAsync(cancellationToken).ConfigureAwait(false);
    }
}
