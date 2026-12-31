using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;
using Npgsql;
using NpgsqlTypes;
using Vietstar.SharedKernel;

namespace Vietstar.Catalog.Media;

/// <summary>What one sweep found and did.</summary>
public sealed record SweepReport
{
    /// <summary>Catalog renditions found in object storage.</summary>
    public int Scanned { get; init; }

    /// <summary>Unreferenced renditions older than the grace period, now deleted.</summary>
    public int Deleted { get; init; }

    /// <summary>Abandoned upload intents removed.</summary>
    public long ExpiredIntents { get; init; }

    /// <summary>The deletion limit was reached; more orphans may remain.</summary>
    public bool Limited { get; init; }

    /// <summary>Another replica held the sweep lock; nothing was done.</summary>
    public bool Skipped { get; init; }
}

/// <summary>
/// Housekeeping that keeps object storage in step with the database (legacy <c>maintenance.rs</c>). An object with
/// neither an image row nor a live upload intent belongs to an upload or deletion that did not finish; the sweep
/// deletes such objects once they are older than the grace period. Because it trusts the database it is connected
/// to, it is guarded against the wrong one: it runs only where enabled, refuses when the database records no
/// photograph at all while storage holds some (a fresh, restored or mistaken database), takes a session advisory
/// lock so one replica sweeps at a time, and stops after a bounded number of deletions per run. It runs outside
/// the command pipeline: it is maintenance with external effects, not a business command.
/// </summary>
public sealed partial class MediaSweep(NpgsqlDataSource dataSource, IMediaStore media, IClock clock, ILogger<MediaSweep> logger)
{
    /// <summary>Objects without a row or intent are left alone while younger than this by their storage timestamp.</summary>
    public static readonly TimeSpan OrphanGrace = TimeSpan.FromHours(1);

    /// <summary>An intent older than this belongs to an upload that can no longer finish.</summary>
    public static readonly TimeSpan UploadIntentTtl = TimeSpan.FromHours(24);

    /// <summary>Most objects one sweep deletes; a larger backlog is finished by later runs.</summary>
    public const int MaxDeletions = 1_000;

    /// <summary>Advisory lock key held by the one sweep running across replicas ("VSMEDIA1").</summary>
    public const long LockKey = 0x5653_4d45_4449_4131;

    private const int Page = 1_000;

    public async Task<SweepReport> SweepAsync(TimeSpan grace, CancellationToken cancellationToken)
    {
        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken).ConfigureAwait(false);
        await using (var tryLock = new NpgsqlCommand("SELECT pg_try_advisory_lock($1)", connection))
        {
            tryLock.Parameters.AddWithValue(LockKey);
            if (!(bool)(await tryLock.ExecuteScalarAsync(cancellationToken).ConfigureAwait(false) ?? false))
            {
                return new SweepReport { Skipped = true };
            }
        }
        try
        {
            return await SweepLockedAsync(grace, cancellationToken).ConfigureAwait(false);
        }
        finally
        {
            try
            {
                await using var unlock = new NpgsqlCommand("SELECT pg_advisory_unlock($1)", connection);
                unlock.Parameters.AddWithValue(LockKey);
                await unlock.ExecuteNonQueryAsync(CancellationToken.None).ConfigureAwait(false);
            }
            catch (NpgsqlException)
            {
                // The lock is released when the connection closes; do not return it to the pool.
                NpgsqlConnection.ClearPool(connection);
                LogUnlockFailed(logger);
            }
        }
    }

    private async Task<SweepReport> SweepLockedAsync(TimeSpan grace, CancellationToken cancellationToken)
    {
        long expiredIntents;
        await using (var expire = dataSource.CreateCommand(
            "DELETE FROM catalog_media_uploads WHERE created_at < clock_timestamp() - $1::bigint * INTERVAL '1 millisecond'"))
        {
            expire.Parameters.AddWithValue((long)UploadIntentTtl.TotalMilliseconds);
            expiredIntents = await expire.ExecuteNonQueryAsync(cancellationToken).ConfigureAwait(false);
        }
        bool recorded;
        await using (var any = dataSource.CreateCommand("SELECT EXISTS (SELECT 1 FROM catalog_product_images)"))
        {
            recorded = (bool)(await any.ExecuteScalarAsync(cancellationToken).ConfigureAwait(false) ?? false);
        }
        var cutoff = clock.UtcNow - grace;
        var scanned = 0;
        var deleted = 0;
        var limited = false;
        var page = new List<StoredObject>(Page);
        await foreach (var stored in media.ListAsync(cancellationToken).ConfigureAwait(false))
        {
            page.Add(stored);
            if (page.Count == Page)
            {
                (deleted, limited) = await SweepPageAsync(page, recorded, cutoff, deleted, cancellationToken).ConfigureAwait(false);
                scanned += page.Count;
                page.Clear();
                if (limited)
                {
                    break;
                }
            }
        }
        if (!limited && page.Count > 0)
        {
            (deleted, limited) = await SweepPageAsync(page, recorded, cutoff, deleted, cancellationToken).ConfigureAwait(false);
            scanned += page.Count;
        }
        if (limited)
        {
            LogLimited(logger, deleted);
        }
        if (deleted > 0 || expiredIntents > 0)
        {
            LogRemoved(logger, deleted, expiredIntents);
        }
        return new SweepReport { Scanned = scanned, Deleted = deleted, ExpiredIntents = expiredIntents, Limited = limited };
    }

    private async Task<(int Deleted, bool Limited)> SweepPageAsync(
        List<StoredObject> objects, bool recorded, DateTimeOffset cutoff, int deletedSoFar, CancellationToken cancellationToken)
    {
        if (!recorded && objects.Count > 0)
        {
            LogWrongDatabase(logger);
            throw new VietstarException(ErrorCode.FailedPrecondition, "the database records no catalog photograph but object storage holds some");
        }
        var candidates = objects.Select(static o => o.Image).Distinct().ToArray();
        var referenced = new HashSet<Guid>();
        await using (var query = dataSource.CreateCommand(
            """
            SELECT id FROM catalog_product_images WHERE id = ANY($1)
            UNION SELECT image_id FROM catalog_media_uploads WHERE image_id = ANY($1)
            """))
        {
            query.Parameters.Add(new NpgsqlParameter { NpgsqlDbType = NpgsqlDbType.Array | NpgsqlDbType.Uuid, Value = candidates });
            await using var reader = await query.ExecuteReaderAsync(cancellationToken).ConfigureAwait(false);
            while (await reader.ReadAsync(cancellationToken).ConfigureAwait(false))
            {
                referenced.Add(reader.GetGuid(0));
            }
        }
        var orphans = objects.Where(o => !referenced.Contains(o.Image) && o.Modified < cutoff).Select(static o => o.Key).ToList();
        var room = MaxDeletions - deletedSoFar;
        var limited = false;
        if (orphans.Count > room)
        {
            orphans.RemoveRange(room, orphans.Count - room);
            limited = true;
        }
        await media.DeleteQuietlyAsync(orphans, cancellationToken).ConfigureAwait(false);
        return (deletedSoFar + orphans.Count, limited);
    }

    [LoggerMessage(Level = LogLevel.Error,
        Message = "the database records no catalog photograph but object storage holds some; the media sweep refuses to run against what may be the wrong database")]
    private static partial void LogWrongDatabase(ILogger logger);

    [LoggerMessage(Level = LogLevel.Warning, Message = "media sweep reached its deletion limit after {Deleted}; the rest waits for the next run")]
    private static partial void LogLimited(ILogger logger, int deleted);

    [LoggerMessage(Level = LogLevel.Information, Message = "orphaned catalog media removed: {Deleted} objects, {ExpiredIntents} expired intents")]
    private static partial void LogRemoved(ILogger logger, int deleted, long expiredIntents);

    [LoggerMessage(Level = LogLevel.Warning, Message = "media sweep lock release failed; connection discarded")]
    private static partial void LogUnlockFailed(ILogger logger);
}

/// <summary>
/// Removes unreferenced photograph objects five minutes after start and then every six hours, only where
/// <c>VIETSTAR_MEDIA_SWEEP=1</c>: on the deployment whose database is the authoritative one, never on a server
/// pointed at a restored, verification or empty database that shares the bucket. Failures are logged and retried
/// at the next run. Each sweep is followed by <see cref="WebpBackfill"/>.
/// </summary>
public sealed partial class MediaSweepService(MediaSweep sweep, WebpBackfill webp, ILogger<MediaSweepService> logger) : BackgroundService
{
    public static readonly TimeSpan FirstRun = TimeSpan.FromMinutes(5);
    public static readonly TimeSpan Interval = TimeSpan.FromHours(6);

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        try
        {
            await Task.Delay(FirstRun, stoppingToken).ConfigureAwait(false);
            using var timer = new PeriodicTimer(Interval);
            do
            {
                try
                {
                    var report = await sweep.SweepAsync(MediaSweep.OrphanGrace, stoppingToken).ConfigureAwait(false);
                    LogFinished(logger, report.Scanned, report.Deleted, report.ExpiredIntents, report.Limited, report.Skipped);
                    if (!report.Skipped)
                    {
                        await webp.RunAsync(stoppingToken).ConfigureAwait(false);
                    }
                }
                catch (Exception error) when (error is not OperationCanceledException)
                {
                    LogFailed(logger, error, (error as VietstarException)?.Code.Wire());
                }
            }
            while (await timer.WaitForNextTickAsync(stoppingToken).ConfigureAwait(false));
        }
        catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)
        {
            // Shutdown was requested: stop quietly.
        }
    }

    [LoggerMessage(Level = LogLevel.Debug,
        Message = "catalog media sweep finished: scanned {Scanned}, deleted {Deleted}, expired intents {ExpiredIntents}, limited {Limited}, skipped {Skipped}")]
    private static partial void LogFinished(ILogger logger, int scanned, int deleted, long expiredIntents, bool limited, bool skipped);

    [LoggerMessage(Level = LogLevel.Warning, Message = "catalog media sweep failed ({Code})")]
    private static partial void LogFailed(ILogger logger, Exception error, string? code);
}
