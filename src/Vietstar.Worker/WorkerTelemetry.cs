using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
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
            services.AddSingleton<OutboxMetrics>();
            services.AddHostedService<OutboxSampler>();
        }
    }
}

/// <summary>Samples the outbox backlog every 30 seconds.</summary>
internal sealed class OutboxSampler(OutboxMetrics metrics) : BackgroundService
{
    private static readonly TimeSpan Interval = TimeSpan.FromSeconds(30);

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        using var timer = new PeriodicTimer(Interval);
        try
        {
            do
            {
                await metrics.SampleAsync(stoppingToken).ConfigureAwait(false);
            }
            while (await timer.WaitForNextTickAsync(stoppingToken).ConfigureAwait(false));
        }
        catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)
        {
            // Shutdown.
        }
    }
}
