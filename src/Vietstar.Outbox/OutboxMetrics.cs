using System.Diagnostics.Metrics;
using Microsoft.Extensions.Logging;
using Npgsql;
using Vietstar.Database;

namespace Vietstar.Outbox;

/// <summary>
/// The outbox backlog as metrics (meter <c>Vietstar.Outbox</c>) for the monitoring stack. A failed sample publishes
/// nothing, so an old value never passes for a current one and the missing-metric alert can fire.
/// </summary>
public sealed partial class OutboxMetrics
{
    private readonly NpgsqlDataSource _source;
    private readonly ILogger<OutboxMetrics> _logger;
    private volatile OutboxBacklog? _backlog;

    public OutboxMetrics(NpgsqlDataSource source, IMeterFactory meters, ILogger<OutboxMetrics> logger)
    {
        ArgumentNullException.ThrowIfNull(meters);
        _source = source;
        _logger = logger;
        // The factory owns the meter and disposes it with the host.
#pragma warning disable CA2000
        var meter = meters.Create("Vietstar.Outbox");
#pragma warning restore CA2000
        meter.CreateObservableGauge("vietstar.outbox.waiting", () => Observe(static b => b.Waiting), "{event}", "Routed events not delivered yet.");
        meter.CreateObservableGauge("vietstar.outbox.oldest.age", () => Observe(static b => b.OldestWaitingSeconds), "s", "Age of the oldest routed event not delivered yet.");
        meter.CreateObservableGauge("vietstar.outbox.dead", () => Observe(static b => b.Dead), "{event}", "Dead events waiting for an operator.");
    }

    /// <summary>Reads the backlog the gauges report until the next sample.</summary>
    public async Task SampleAsync(CancellationToken ct)
    {
        try
        {
            _backlog = await OutboxOperations.BacklogAsync(_source, ct).ConfigureAwait(false);
        }
        catch (Exception error) when (DatabaseErrors.IsDatabaseFailure(error))
        {
            _backlog = null;
            LogSampleFailed(DatabaseErrors.Postgres(error)?.SqlState);
        }
    }

    private IEnumerable<Measurement<T>> Observe<T>(Func<OutboxBacklog, T> value)
        where T : struct => _backlog is { } backlog ? [new Measurement<T>(value(backlog))] : [];

    [LoggerMessage(Level = LogLevel.Warning, Message = "outbox backlog sample failed (sqlstate {SqlState})")]
    private partial void LogSampleFailed(string? sqlState);
}
