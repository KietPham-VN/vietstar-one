using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;
using Vietstar.Catalog.Features.ExpireLeads;
using Vietstar.Catalog.Maintenance;
using Vietstar.Outbox;

namespace Vietstar.Worker.Composition;

/// <summary>
/// Deletes website leads whose retention has ended. Each pass drains full batches, so the first pass after start-up
/// (or after a database restore) catches up on the whole backlog. A batch is never cut short: shutdown is checked
/// between batches, and the rest waits for the next pass.
/// </summary>
internal sealed partial class CatalogHousekeeping : IHousekeepingTask
{
    private readonly Func<int, Task<long>> _expireBatch;
    private readonly IHostApplicationLifetime _lifetime;
    private readonly ILogger<CatalogHousekeeping> _logger;

    public CatalogHousekeeping(IServiceProvider services, IHostApplicationLifetime lifetime, ILogger<CatalogHousekeeping> logger)
        : this(batch => CatalogMaintenance.ExpireLeadsAsync(services, batch, CancellationToken.None), lifetime, logger)
    {
    }

    /// <summary>For tests: <paramref name="expireBatch"/> deletes one batch of the given size and returns the count.</summary>
    internal CatalogHousekeeping(Func<int, Task<long>> expireBatch, IHostApplicationLifetime lifetime, ILogger<CatalogHousekeeping> logger)
    {
        _expireBatch = expireBatch;
        _lifetime = lifetime;
        _logger = logger;
    }

    public string Name => "catalog-leads";

    internal int Batch { get; init; } = ExpireLeads.DefaultBatch;

    public async Task<long> RunAsync(CancellationToken cancellationToken)
    {
        long removed = 0;
        var batches = 0;
        while (true)
        {
            if (_lifetime.ApplicationStopping.IsCancellationRequested || cancellationToken.IsCancellationRequested)
            {
                LogInterrupted(_logger, removed, batches);
                return removed;
            }
            var count = await _expireBatch(Batch).ConfigureAwait(false);
            removed += count;
            batches++;
            if (count < Batch)
            {
                // CleanupService logs the total under this task's name.
                return removed;
            }
        }
    }

    [LoggerMessage(Level = LogLevel.Warning, Message = "expired-lead cleanup stopped by shutdown after {Removed} leads in {Batches} batches; the rest waits for the next pass")]
    private static partial void LogInterrupted(ILogger logger, long removed, int batches);
}
