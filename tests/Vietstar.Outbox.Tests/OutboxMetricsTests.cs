using System.Diagnostics.Metrics;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging.Abstractions;
using Npgsql;

namespace Vietstar.Outbox.Tests;

/// <summary>The backlog metrics, which the outbox alerts read (docs/infrastructure/monitoring.md).</summary>
public sealed class OutboxMetricsTests : OutboxTestBase
{
    private static readonly Dictionary<string, double> Nothing = [];

    /// <summary>What an exporter would collect now, by instrument.</summary>
    private static Dictionary<string, double> Collect(IMeterFactory meters)
    {
        var values = new Dictionary<string, double>();
        using var listener = new MeterListener
        {
            InstrumentPublished = (instrument, l) =>
            {
                if (instrument.Meter.Name == "Vietstar.Outbox" && ReferenceEquals(instrument.Meter.Scope, meters))
                {
                    l.EnableMeasurementEvents(instrument);
                }
            },
        };
        listener.SetMeasurementEventCallback<long>((instrument, value, _, _) => values[instrument.Name] = value);
        listener.SetMeasurementEventCallback<double>((instrument, value, _, _) => values[instrument.Name] = value);
        listener.Start();
        listener.RecordObservableInstruments();
        return values;
    }

    [Fact]
    public async Task a_sample_publishes_the_backlog_and_a_failed_one_publishes_nothing()
    {
        await using var services = new ServiceCollection().AddMetrics().BuildServiceProvider();
        var meters = services.GetRequiredService<IMeterFactory>();
        await using var source = NpgsqlDataSource.Create(Host.Database.ConnectionString);
        var metrics = new OutboxMetrics(source, meters, NullLogger<OutboxMetrics>.Instance);
        Assert.Equal(Nothing, Collect(meters));

        await Host.Worker(new ProjectionConsumer("read-model")).RegisterAsync(Ct);
        await Host.SubmitAsync(await Host.CreateAsync(), 0, 1, "one");
        await Host.ExecuteAsync("UPDATE outbox_events SET created_at = created_at - INTERVAL '10 minutes'");
        await metrics.SampleAsync(Ct);
        var published = Collect(meters);
        Assert.Equal((1, 0), (published["vietstar.outbox.waiting"], published["vietstar.outbox.dead"]));
        Assert.InRange(published["vietstar.outbox.oldest.age"], 600, 660);

        // An old value must not pass for a current one.
        await Host.ExecuteAsync("ALTER TABLE outbox_events RENAME TO outbox_events_gone");
        await metrics.SampleAsync(Ct);
        Assert.Equal(Nothing, Collect(meters));
    }
}
