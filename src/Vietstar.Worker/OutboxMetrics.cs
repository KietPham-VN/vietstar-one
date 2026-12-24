using System.Diagnostics.Metrics;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;
using Npgsql;
using Vietstar.Database;
using Vietstar.Hosting;
using Vietstar.Outbox;

namespace Vietstar.Worker;

internal static class WorkerTelemetry
{
    /// <summary>Traces, metrics and the backlog sampler, when a collector is configured.</summary>
    public static void AddWorkerTelemetry(this IServiceCollection services)
    {
        if (services.AddVietstarTelemetry("vietstar-worker"))
        {
            services.AddHostedService<OutboxMetrics>();
        }
    }
}

/// <summary>
/// Samples the outbox backlog for the monitoring stack (meter <c>Vietstar.Outbox</c>). A failed sample publishes
/// nothing, so an old value never passes for a current one and the missing-metric alert can fire.
/// </summary>
internal sealed partial class OutboxMetrics : BackgroundService
{
    private static readonly TimeSpan Interval = TimeSpan.FromSeconds(30);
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

    internal async Task SampleAsync(CancellationToken ct)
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

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        using var timer = new PeriodicTimer(Interval);
        try
        {
            do
            {
                await SampleAsync(stoppingToken).ConfigureAwait(false);
            }
            while (await timer.WaitForNextTickAsync(stoppingToken).ConfigureAwait(false));
        }
        catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)
        {
            // Shutdown.
        }
    }

    private IEnumerable<Measurement<T>> Observe<T>(Func<OutboxBacklog, T> value)
        where T : struct => _backlog is { } backlog ? [new Measurement<T>(value(backlog))] : [];

    [LoggerMessage(Level = LogLevel.Warning, Message = "outbox backlog sample failed (sqlstate {SqlState})")]
    private partial void LogSampleFailed(string? sqlState);
}
