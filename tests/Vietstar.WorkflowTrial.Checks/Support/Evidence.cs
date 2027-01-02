using System.Text.Json;
using System.Text.Json.Nodes;

namespace Vietstar.WorkflowTrial.Checks.Support;

/// <summary>
/// What a run measured on the running engine, one object per criterion, in <c>artifacts/workflow-trial</c>. Each row names
/// its commit and CI run, so that a decision never reads the numbers of another one. Numbers and codes only.
/// </summary>
public static class Evidence
{
    public const string StopOne = "stop1.json";
    private static readonly JsonSerializerOptions Indented = new() { WriteIndented = true };

    public static string Folder { get; } = Path.Combine(Root(), "artifacts", "workflow-trial");

    public static string Commit { get; } = Environment.GetEnvironmentVariable("GITHUB_SHA") ?? "local";

    /// <summary>Writes the row first, so that a failure leaves its number too, then requires it to pass.</summary>
    public static void Require(string file, string criterion, string measured, string threshold, bool passed)
    {
        Write(file, criterion, measured, threshold, passed);
        Assert.True(passed, $"{criterion}: {measured}; required: {threshold}");
    }

    /// <summary>Writes a row. A result of <c>null</c> records a remaining risk, which has no threshold.</summary>
    public static void Write(string file, string criterion, string measured, string threshold, bool? passed)
    {
        var path = Path.Combine(Folder, file);
        Directory.CreateDirectory(Folder);
        var rows = File.Exists(path) ? JsonNode.Parse(File.ReadAllText(path))!.AsArray() : [];
        rows.Add(new JsonObject
        {
            ["criterion"] = criterion,
            ["class"] = "runtime",
            ["measured"] = measured,
            ["threshold"] = threshold,
            ["passed"] = passed,
            ["commit"] = Commit,
            ["run"] = Environment.GetEnvironmentVariable("GITHUB_RUN_ID") ?? "local",
            ["at"] = DateTimeOffset.UtcNow,
        });
        WriteJson(file, rows);
    }

    public static void WriteJson(string file, JsonNode content) =>
        File.WriteAllText(Path.Combine(Folder, file), content.ToJsonString(Indented) + "\n");

    public static string? Read(string file)
    {
        var path = Path.Combine(Folder, file);
        return File.Exists(path) ? File.ReadAllText(path) : null;
    }

    private static string Root()
    {
        var directory = new DirectoryInfo(AppContext.BaseDirectory);
        while (directory is not null && !File.Exists(Path.Combine(directory.FullName, "Vietstar.slnx")))
        {
            directory = directory.Parent;
        }
        return directory?.FullName ?? throw new InvalidOperationException("The checks run from a build inside the repository.");
    }
}
