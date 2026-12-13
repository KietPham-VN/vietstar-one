using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;
using Npgsql;
using Vietstar.Database;
using Vietstar.Outbox;

namespace Vietstar.Worker;

/// <summary>Runs the outbox delivery loop until shutdown, then drains the active batch.</summary>
internal sealed class OutboxDeliveryService(OutboxWorker worker) : BackgroundService
{
    protected override Task ExecuteAsync(CancellationToken stoppingToken) => worker.RunAsync(stoppingToken);
}

/// <summary>
/// Expired receipts, outbox retention and module housekeeping on the cleanup interval, starting at once
/// (legacy <c>clean_up</c>). Each pass drains full batches until a short batch or shutdown.
/// </summary>
internal sealed partial class CleanupService(
    NpgsqlDataSource source,
    WorkerSettings settings,
    IEnumerable<IHousekeepingTask> housekeeping,
    ILogger<CleanupService> logger) : BackgroundService
{
    private const int PurgeBatch = 1_000;

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        var delay = TimeSpan.Zero;
        while (true)
        {
            try
            {
                await Task.Delay(delay, stoppingToken).ConfigureAwait(false);
            }
            catch (OperationCanceledException)
            {
                return;
            }
            delay = settings.CleanupInterval;
            await RemoveExpiredReceiptsAsync(stoppingToken).ConfigureAwait(false);
            await PurgeOldEventsAsync(stoppingToken).ConfigureAwait(false);
            foreach (var task in housekeeping)
            {
                try
                {
                    var removed = await task.RunAsync(CancellationToken.None).ConfigureAwait(false);
                    if (removed > 0)
                    {
                        LogHousekeeping(task.Name, removed);
                    }
                }
                catch (Exception error) when (error is not OutOfMemoryException)
                {
                    LogHousekeepingFailed(task.Name, DatabaseErrors.Postgres(error)?.SqlState, error.GetType().Name);
                }
            }
        }
    }

    private async Task RemoveExpiredReceiptsAsync(CancellationToken stoppingToken)
    {
        long removed = 0;
        try
        {
            while (true)
            {
                var count = await OutboxOperations.CleanupExpiredReceiptsAsync(source, OutboxOperations.MaxReceiptCleanupBatch, CancellationToken.None).ConfigureAwait(false);
                removed += count;
                if (count < OutboxOperations.MaxReceiptCleanupBatch || stoppingToken.IsCancellationRequested)
                {
                    break;
                }
            }
        }
        catch (Exception error) when (DatabaseErrors.IsDatabaseFailure(error))
        {
            LogReceiptCleanupFailed(DatabaseErrors.Postgres(error)?.SqlState);
        }
        if (removed > 0)
        {
            LogReceiptsRemoved(removed);
        }
    }

    private async Task PurgeOldEventsAsync(CancellationToken stoppingToken)
    {
        long finished = 0, unrouted = 0;
        try
        {
            while (true)
            {
                var batch = await OutboxOperations.PurgeAsync(source, settings.Retention, PurgeBatch, CancellationToken.None).ConfigureAwait(false);
                finished += batch.Finished;
                unrouted += batch.Unrouted;
                if (batch.Finished + batch.Unrouted < PurgeBatch || stoppingToken.IsCancellationRequested)
                {
                    break;
                }
            }
        }
        catch (Exception error) when (DatabaseErrors.IsDatabaseFailure(error))
        {
            LogRetentionFailed(DatabaseErrors.Postgres(error)?.SqlState);
        }
        if (finished + unrouted > 0)
        {
            LogPurged(finished, unrouted);
        }
    }

    [LoggerMessage(Level = LogLevel.Information, Message = "expired command receipts removed ({Removed})")]
    private partial void LogReceiptsRemoved(long removed);

    [LoggerMessage(Level = LogLevel.Warning, Message = "expired receipt cleanup failed (sqlstate {SqlState})")]
    private partial void LogReceiptCleanupFailed(string? sqlState);

    [LoggerMessage(Level = LogLevel.Information, Message = "old outbox events removed (finished {Finished}, unrouted {Unrouted})")]
    private partial void LogPurged(long finished, long unrouted);

    [LoggerMessage(Level = LogLevel.Warning, Message = "outbox retention failed (sqlstate {SqlState})")]
    private partial void LogRetentionFailed(string? sqlState);

    [LoggerMessage(Level = LogLevel.Information, Message = "housekeeping {Task} removed {Removed} rows")]
    private partial void LogHousekeeping(string task, long removed);

    [LoggerMessage(Level = LogLevel.Warning, Message = "housekeeping {Task} failed (sqlstate {SqlState}, {ErrorType})")]
    private partial void LogHousekeepingFailed(string task, string? sqlState, string errorType);
}
