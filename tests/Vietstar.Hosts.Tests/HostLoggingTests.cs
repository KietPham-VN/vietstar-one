using System.Diagnostics;
using System.Globalization;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Logging.Console;
using Microsoft.Extensions.Options;
using Npgsql;
using Vietstar.Hosting;

namespace Vietstar.Hosts.Tests;

/// <summary>What the hosts write to standard output, before any collector reads it.</summary>
public sealed class HostLoggingTests
{
    /// <summary>One entry as the configured console writes it.</summary>
    private static string Write(string message, Exception? exception, params object[] scopes) => Write(LogLevel.Error, message, exception, scopes);

    private static string Write(LogLevel level, string message, Exception? exception, params object[] scopes)
    {
        using var services = new ServiceCollection().AddLogging(static logging => logging.AddVietstarConsole()).BuildServiceProvider();
        var name = services.GetRequiredService<IOptions<ConsoleLoggerOptions>>().Value.FormatterName;
        var formatter = services.GetServices<ConsoleFormatter>().Single(f => f.Name == name);
        var provider = new LoggerExternalScopeProvider();
        foreach (var scope in scopes)
        {
            provider.Push(scope);
        }
        using var writer = new StringWriter();
        formatter.Write(new LogEntry<string>(level, "Vietstar.Test", new EventId(7), message, exception, static (state, error) => state + error?.Message), provider, writer);
        return writer.ToString();
    }

    private static Exception Thrown(Action action) => Record.Exception(action) ?? throw new UnreachableException();

    [Fact]
    public void An_entry_is_one_line_with_time_level_category_scopes_and_message() =>
        Assert.Matches(@"\A\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z fail: Vietstar\.Test\[7\] => RequestId:1 first second" + Environment.NewLine + @"\z", Write("first\nsecond", null, "RequestId:1"));

    [Theory]
    [InlineData(LogLevel.Trace, "trce")]
    [InlineData(LogLevel.Debug, "dbug")]
    [InlineData(LogLevel.Information, "info")]
    [InlineData(LogLevel.Warning, "warn")]
    [InlineData(LogLevel.Error, "fail")]
    [InlineData(LogLevel.Critical, "crit")]
    public void The_level_has_the_name_the_collector_reads(LogLevel level, string name) =>
        Assert.Contains($"Z {name}: Vietstar.Test[7] done", Write(level, "done", null), StringComparison.Ordinal);

    [Fact]
    public void An_exception_keeps_types_and_stack_but_not_the_value_it_quotes()
    {
        const string typed = "Nguyen Van An 0912345678";
        var parse = Thrown(static () => _ = int.Parse(typed, CultureInfo.InvariantCulture));
        Assert.Contains(typed, parse.Message, StringComparison.Ordinal);

        var line = Write("unexpected failure", new AggregateException(typed, new InvalidOperationException(typed, parse), new TimeoutException(typed)));

        Assert.DoesNotContain(typed, line, StringComparison.Ordinal);
        Assert.DoesNotContain("0912345678", line, StringComparison.Ordinal);
        Assert.Contains("System.AggregateException ---> System.InvalidOperationException ---> System.FormatException at System.", line, StringComparison.Ordinal);
        Assert.Contains("---> System.TimeoutException", line, StringComparison.Ordinal);
        Assert.Contains(nameof(An_exception_keeps_types_and_stack_but_not_the_value_it_quotes), line, StringComparison.Ordinal);
    }

    [Fact]
    public void A_database_error_keeps_its_sqlstate_only()
    {
        var line = Write("failed", new PostgresException("invalid input syntax for type uuid: \"an@example.test\"", "ERROR", "ERROR", "22P02"));
        Assert.Contains("Npgsql.PostgresException (sqlstate 22P02)", line, StringComparison.Ordinal);
        Assert.DoesNotContain("example.test", line, StringComparison.Ordinal);
    }
}
