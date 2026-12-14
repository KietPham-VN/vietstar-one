namespace Vietstar.Identity.Tests.Harness;

/// <summary>Timings and observations the migration report quotes, appended to identity-measurements.log next to the test binary.</summary>
public static class Measurements
{
    private static readonly Lock Gate = new();

    public static void Record(string line)
    {
        TestContext.Current.TestOutputHelper?.WriteLine(line);
        lock (Gate)
        {
            File.AppendAllText(Path.Combine(AppContext.BaseDirectory, "identity-measurements.log"),
                $"{DateTimeOffset.UtcNow:O} {TestContext.Current.Test?.TestDisplayName}: {line}{Environment.NewLine}");
        }
    }
}
