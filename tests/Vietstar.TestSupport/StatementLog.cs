using System.Collections.Concurrent;
using Microsoft.Extensions.Logging;
using Npgsql;

namespace Vietstar.TestSupport;

/// <summary>
/// Records what a data source sends to PostgreSQL, so a test can pin the number of round trips of an operation:
/// each executed command or batch is one, and so is each commit or rollback. <c>BEGIN</c> is not: Npgsql sends it
/// with the next statement.
/// </summary>
public sealed class StatementLog : ILoggerFactory
{
    private readonly ConcurrentQueue<string> _statements = new();
    private int _transactionEnds;

    /// <summary>The SQL of every command or batch executed since the last <see cref="Clear"/>, in order.</summary>
    public IReadOnlyList<string> Statements => [.. _statements];

    /// <summary>Commits and rollbacks since the last <see cref="Clear"/>.</summary>
    public int TransactionEnds => Volatile.Read(ref _transactionEnds);

    /// <summary>Round trips since the last <see cref="Clear"/>.</summary>
    public int RoundTrips => _statements.Count + TransactionEnds;

    public int Count(string fragment) => _statements.Count(sql => sql.Contains(fragment, StringComparison.Ordinal));

    public void Clear()
    {
        _statements.Clear();
        Volatile.Write(ref _transactionEnds, 0);
    }

    /// <summary>A data source that reports to this log.</summary>
    public NpgsqlDataSource CreateDataSource(string connectionString)
    {
        var builder = new NpgsqlDataSourceBuilder(connectionString);
        builder.UseLoggerFactory(this);
        return builder.Build();
    }

    public ILogger CreateLogger(string categoryName) => new Recorder(this, categoryName);

    public void AddProvider(ILoggerProvider provider)
    {
        // Nothing else listens.
    }

    public void Dispose()
    {
        // Nothing to release.
    }

    private sealed class Recorder(StatementLog log, string category) : ILogger
    {
        public IDisposable? BeginScope<TState>(TState state) where TState : notnull => null;

        public bool IsEnabled(LogLevel logLevel) => category is "Npgsql.Command" or "Npgsql.Transaction";

        public void Log<TState>(LogLevel logLevel, EventId eventId, TState state, Exception? exception, Func<TState, Exception?, string> formatter)
        {
            var message = formatter(state, exception);
            if (category == "Npgsql.Command" && message.Contains("execution completed", StringComparison.Ordinal))
            {
                log._statements.Enqueue(message);
            }
            else if (category == "Npgsql.Transaction"
                     && (message.Contains("Committed transaction", StringComparison.Ordinal) || message.Contains("Rolled back transaction", StringComparison.Ordinal)))
            {
                Interlocked.Increment(ref log._transactionEnds);
            }
        }
    }
}
