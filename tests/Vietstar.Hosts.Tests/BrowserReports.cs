using System.Collections.Concurrent;
using System.Diagnostics.Metrics;
using System.Globalization;
using System.Net;
using System.Text;
using Microsoft.Extensions.Logging;

namespace Vietstar.Hosts.Tests;

/// <summary>What the tests of the browser's report endpoints share: a sender, the log lines and the measurements.</summary>
internal static class BrowserReports
{
    public const string Origin = "http://localhost:4200";

    public static async Task<HttpStatusCode> PostAsync(HttpClient http, int port, string path, string body, string? origin = Origin)
    {
        using var request = new HttpRequestMessage(HttpMethod.Post, new Uri($"http://127.0.0.1:{port}{path}"))
        {
            Content = new StringContent(body, Encoding.UTF8, "application/json"),
        };
        if (origin is not null)
        {
            request.Headers.Add("Origin", origin);
        }
        using var response = await http.SendAsync(request, TestContext.Current.CancellationToken);
        return response.StatusCode;
    }

    /// <summary>The log lines of the given level and above.</summary>
    public sealed class Lines(LogLevel least) : ILoggerProvider, ILogger
    {
        public ConcurrentQueue<string> Written { get; } = new();

        public ILogger CreateLogger(string categoryName) => this;

        public IDisposable? BeginScope<TState>(TState state)
            where TState : notnull => null;

        public bool IsEnabled(LogLevel logLevel) => logLevel >= least;

        public void Log<TState>(LogLevel logLevel, Microsoft.Extensions.Logging.EventId eventId, TState state, Exception? exception, Func<TState, Exception?, string> formatter)
        {
            // The logger that fans out to every provider asks only whether one of them is enabled.
            if (IsEnabled(logLevel))
            {
                Written.Enqueue(formatter(state, exception));
            }
        }

        public void Dispose()
        {
            // Nothing to release.
        }
    }

    /// <summary>Every measurement of the server's own meter, as "name value label=value ...".</summary>
    public sealed class Measurements : IDisposable
    {
        private readonly MeterListener _listener = new()
        {
            InstrumentPublished = static (instrument, self) =>
            {
                if (instrument.Meter.Name == "Vietstar.Server")
                {
                    self.EnableMeasurementEvents(instrument);
                }
            },
        };

        public Measurements()
        {
            _listener.SetMeasurementEventCallback<int>((instrument, value, tags, _) => Taken.Enqueue(Text(instrument, value, tags)));
            _listener.SetMeasurementEventCallback<long>((instrument, value, tags, _) => Taken.Enqueue(Text(instrument, value, tags)));
            _listener.SetMeasurementEventCallback<double>((instrument, value, tags, _) => Taken.Enqueue(Text(instrument, value, tags)));
            _listener.Start();
        }

        public ConcurrentQueue<string> Taken { get; } = new();

        /// <summary>Reads the gauges, which report only when asked.</summary>
        public void Observe() => _listener.RecordObservableInstruments();

        public void Dispose() => _listener.Dispose();

        private static string Text<T>(Instrument instrument, T value, ReadOnlySpan<KeyValuePair<string, object?>> tags)
            where T : struct, IFormattable =>
            string.Join(' ', [instrument.Name, value.ToString(null, CultureInfo.InvariantCulture), .. tags.ToArray().Select(static tag => $"{tag.Key}={tag.Value}")]);
    }
}
