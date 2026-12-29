using System.Globalization;
using System.Text.RegularExpressions;

namespace Vietstar.TestSupport;

/// <summary>
/// Compares a text with the approved one in the test project's <c>Snapshots</c> directory. A difference fails the test
/// and leaves the new text beside the test binaries; approving it is copying it over the file in <c>Snapshots</c>, so
/// that the change of the format is read in the pull request.
/// </summary>
public static partial class Snapshot
{
    public static void Matches(string name, string actual)
    {
        ArgumentException.ThrowIfNullOrEmpty(name);
        ArgumentNullException.ThrowIfNull(actual);
        var directory = Path.Combine(AppContext.BaseDirectory, "Snapshots");
        var approved = Path.Combine(directory, name + ".txt");
        var expected = File.Exists(approved) ? File.ReadAllText(approved).ReplaceLineEndings("\n").TrimEnd('\n').Split('\n') : [];
        var received = actual.ReplaceLineEndings("\n").TrimEnd('\n').Split('\n');
        if (expected.AsSpan().SequenceEqual(received))
        {
            return;
        }
        Directory.CreateDirectory(directory);
        var path = Path.Combine(directory, name + ".received.txt");
        File.WriteAllText(path, string.Join('\n', received) + "\n");
        var line = expected.Zip(received).TakeWhile(static pair => pair.First == pair.Second).Count();
        throw new InvalidOperationException(
            $"""
            {name} differs from Snapshots/{name}.txt at line {line + 1}
              approved: {expected.ElementAtOrDefault(line) ?? "(end)"}
              received: {received.ElementAtOrDefault(line) ?? "(end)"}
            The whole new text: {path}
            """);
    }

    /// <summary>Replaces what differs in every run: identifiers become id-1, id-2 … in order of appearance, timestamps "time".</summary>
    public static string Normalize(string text)
    {
        var ids = new Dictionary<string, string>(StringComparer.Ordinal);
        var named = Identifier().Replace(text, match =>
        {
            if (!ids.TryGetValue(match.Value, out var id))
            {
                id = string.Create(CultureInfo.InvariantCulture, $"id-{ids.Count + 1}");
                ids.Add(match.Value, id);
            }
            return id;
        });
        return Timestamp().Replace(named, "time");
    }

    [GeneratedRegex("[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}", RegexOptions.CultureInvariant | RegexOptions.ExplicitCapture)]
    private static partial Regex Identifier();

    [GeneratedRegex(@"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})", RegexOptions.CultureInvariant | RegexOptions.ExplicitCapture)]
    private static partial Regex Timestamp();
}
