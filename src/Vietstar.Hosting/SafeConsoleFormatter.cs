using System.Data.Common;
using System.Globalization;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Logging.Console;

namespace Vietstar.Hosting;

/// <summary>
/// The framework's single-line console format, except that an exception is written without its message: a parser or
/// PostgreSQL quotes the value it refused, which can be anything a customer typed. What finds the fault stays: the
/// types of the whole chain, the SQLSTATE and the stack traces, which hold only the names of code.
/// </summary>
internal sealed class SafeConsoleFormatter() : ConsoleFormatter(FormatterName)
{
    public const string FormatterName = "vietstar";

    public override void Write<TState>(in LogEntry<TState> logEntry, IExternalScopeProvider? scopeProvider, TextWriter textWriter)
    {
        ArgumentNullException.ThrowIfNull(textWriter);
        // Formatted without the exception: a formatter may add its message.
        var message = logEntry.Formatter?.Invoke(logEntry.State, null) ?? string.Empty;
        textWriter.Write(DateTimeOffset.UtcNow.ToString("yyyy-MM-dd'T'HH:mm:ss.fff'Z' ", CultureInfo.InvariantCulture));
        textWriter.Write($"{Level(logEntry.LogLevel)}: {logEntry.Category}[{logEntry.EventId.Id}]");
        scopeProvider?.ForEachScope(static (scope, writer) => writer.Write(" => " + OneLine($"{scope}")), textWriter);
        textWriter.Write(" " + OneLine(message));
        if (logEntry.Exception is { } exception)
        {
            WriteException(textWriter, " ", exception);
        }
        textWriter.Write(Environment.NewLine);
    }

    private static void WriteException(TextWriter writer, string separator, Exception exception)
    {
        writer.Write(separator + exception.GetType().FullName);
        if (exception is DbException { SqlState: { } state })
        {
            writer.Write($" (sqlstate {state})");
        }
        if (exception.StackTrace is { } stack)
        {
            writer.Write(" " + OneLine(stack.Trim()));
        }
        if (exception is AggregateException many)
        {
            foreach (var cause in many.InnerExceptions)
            {
                WriteException(writer, " ---> ", cause);
            }
        }
        else if (exception.InnerException is { } inner)
        {
            WriteException(writer, " ---> ", inner);
        }
    }

    private static string OneLine(string text) => text.ReplaceLineEndings(" ");

    // The names the framework's own formatter uses; the collector reads the level from them.
    private static string Level(LogLevel level) => level switch
    {
        LogLevel.Trace => "trce",
        LogLevel.Debug => "dbug",
        LogLevel.Information => "info",
        LogLevel.Warning => "warn",
        LogLevel.Error => "fail",
        _ => "crit",
    };
}
