using Microsoft.Extensions.Logging;
using Npgsql;
using Vietstar.SharedKernel;

namespace Vietstar.Catalog.Media;

/// <summary>
/// Makes the WebP renditions of photographs that an earlier release stored as JPEG only, from their display rendition.
/// Like <see cref="MediaSweep"/> it is maintenance outside the command pipeline: the photograph and its product do not
/// change. Safe to stop and to run twice: a photograph is marked only when all its renditions are stored, the same bytes
/// are made again until then. Nothing is deleted but what it made for a photograph that is gone by then. It takes the
/// slots of the uploads, one photograph at a time.
/// </summary>
public sealed partial class WebpBackfill(NpgsqlDataSource dataSource, IMediaStore media, ImageJobs jobs, ILogger<WebpBackfill> logger)
{
    private const int Page = 100;

    /// <summary>
    /// Goes once over the photographs without WebP renditions and returns how many got them. One that cannot be read is
    /// logged and left as it is; a database or store that does not answer ends the run.
    /// </summary>
    public async Task<int> RunAsync(CancellationToken cancellationToken)
    {
        var made = 0;
        var after = Guid.Empty;
        while (await PendingAsync(after, cancellationToken).ConfigureAwait(false) is { Count: > 0 } pending)
        {
            foreach (var (image, keys) in pending)
            {
                made += await MakeAsync(image, keys, cancellationToken).ConfigureAwait(false) ? 1 : 0;
                after = image;
            }
        }
        if (made > 0)
        {
            LogMade(logger, made);
        }
        return made;
    }

    private async Task<bool> MakeAsync(Guid image, ImageKeys keys, CancellationToken cancellationToken)
    {
        if (await media.GetAsync(keys.Display, cancellationToken).ConfigureAwait(false) is not { } display)
        {
            LogUnreadable(logger, image, "missing");
            return false;
        }
        IReadOnlyList<EncodedWebp> renditions;
        try
        {
            renditions = await jobs.RunAsync(() => ImageProcessor.WebpOf(display)).ConfigureAwait(false);
        }
        catch (VietstarException error) when (error.Code is ErrorCode.InvalidInput)
        {
            LogUnreadable(logger, image, "not a JPEG");
            return false;
        }
        foreach (var webp in renditions)
        {
            await media.PutAsync(keys.Of(webp.Variant), webp.Bytes, cancellationToken).ConfigureAwait(false);
        }
        await using var mark = dataSource.CreateCommand("UPDATE catalog_product_images SET has_webp = TRUE WHERE id = $1");
        mark.Parameters.AddWithValue(image);
        if (await mark.ExecuteNonQueryAsync(cancellationToken).ConfigureAwait(false) == 1)
        {
            return true;
        }
        // Deleted meanwhile, perhaps before these were stored. The sweep would not find them if it was the last photograph.
        await media.DeleteQuietlyAsync([.. renditions.Select(webp => keys.Of(webp.Variant))], cancellationToken).ConfigureAwait(false);
        return false;
    }

    private async Task<List<(Guid Image, ImageKeys Keys)>> PendingAsync(Guid after, CancellationToken cancellationToken)
    {
        var pending = new List<(Guid, ImageKeys)>(Page);
        await using var query = dataSource.CreateCommand(
            "SELECT id, display_key, thumbnail_key FROM catalog_product_images WHERE NOT has_webp AND id > $1 ORDER BY id LIMIT $2");
        query.Parameters.AddWithValue(after);
        query.Parameters.AddWithValue(Page);
        await using var reader = await query.ExecuteReaderAsync(cancellationToken).ConfigureAwait(false);
        while (await reader.ReadAsync(cancellationToken).ConfigureAwait(false))
        {
            pending.Add((reader.GetGuid(0), new ImageKeys(reader.GetString(1), reader.GetString(2))));
        }
        return pending;
    }

    [LoggerMessage(Level = LogLevel.Information, Message = "WebP renditions made for {Made} photographs stored without them")]
    private static partial void LogMade(ILogger logger, int made);

    [LoggerMessage(Level = LogLevel.Warning, Message = "photograph {Image} keeps its JPEG renditions only: its display rendition is {Reason}")]
    private static partial void LogUnreadable(ILogger logger, Guid image, string reason);
}
