using System.Text.Json;
using System.Text.Json.Nodes;

namespace Vietstar.WorkflowTrial.Checks.StopOne;

public enum Outcome
{
    Passed,
    Failed,
    Unknown,
}

/// <summary>The result of one criterion of the first stop.</summary>
public sealed record Verdict(string Criterion, Outcome Outcome, string Measured, string Threshold);

/// <summary>
/// Decides the first stop of the trial from the files its run left: what was measured on the engine, the image's bill
/// of materials and its vulnerability scan. A criterion without evidence is <see cref="Outcome.Unknown"/>, which
/// blocks like a failure. There is no way to waive a criterion here.
/// </summary>
public static class Gate
{
    /// <summary>What the checks of the running engine must have measured.</summary>
    public static IReadOnlyList<string> Measured { get; } =
    [
        "postgresql-18",
        "ready-seconds",
        "idle-memory",
        "peak-memory",
        "connections",
        "memory-limit",
        "clock-skew",
        "default-administrator",
        "demo-processes",
        "credentials-required",
        "actuator",
        "own-database-only",
        "role-rights",
        "container-hardening",
        "published-ports",
        "way-out",
        "way-in",
        "removal",
    ];

    public static IReadOnlyList<Verdict> Evaluate(string? evidence, string? sbom, string? scan, string licences, string image, string commit)
    {
        var rows = Rows(evidence, commit).ToLookup(row => (string?)row["criterion"]);
        return
        [
            .. Measured.Select(criterion => FromEvidence(criterion, rows[criterion].MinBy(Certainty))),
            FromInventory(Inventory.Components(Parse(sbom) as JsonObject, licences)),
            FromScan(Parse(scan) as JsonObject, image),
        ];
    }

    /// <summary>Remaining risks the run recorded: they have no threshold and decide nothing.</summary>
    public static IReadOnlyList<Verdict> Risks(string? evidence, string commit) =>
        [.. Rows(evidence, commit).Where(row => (string?)row["threshold"] == "recorded").Select(row => FromEvidence((string)row["criterion"]!, row))];

    // Of several measurements in one run the worst counts: a retry does not hide a failure.
    private static int Certainty(JsonObject row) => (bool?)row["passed"] switch { false => 0, null => 1, true => 2 };

    private static IEnumerable<JsonObject> Rows(string? evidence, string commit) => (Parse(evidence) as JsonArray ?? []).OfType<JsonObject>()
        .Where(row => (string?)row["class"] == "runtime" && (string?)row["commit"] == commit);

    private static Verdict FromEvidence(string criterion, JsonObject? row) => new(
        criterion,
        (bool?)row?["passed"] switch { true => Outcome.Passed, false => Outcome.Failed, null => Outcome.Unknown },
        (string?)row?["measured"] ?? "no measurement of this commit",
        (string?)row?["threshold"] ?? "-");

    private static Verdict FromInventory(IReadOnlyList<Component> components)
    {
        var refused = components.Where(c => c.Outcome == Outcome.Failed).ToList();
        var unknown = components.Where(c => c.Outcome == Outcome.Unknown).ToList();
        var complete = components.Count > 0 && unknown.Count == 0 ? Outcome.Passed : Outcome.Unknown;
        var named = string.Concat(refused.Select(c => $"; not free: {c.Name} {c.Version} ({c.Licence})"))
            + string.Concat(unknown.Select(c => $"; unknown: {c.Name} {c.Version} ({c.Licence})"));
        return new(
            "licences",
            refused.Count > 0 ? Outcome.Failed : complete,
            $"{components.Count} components, {refused.Count} not free to use, {unknown.Count} unknown{named}",
            "every component has a known licence that is free to use");
    }

    private static Verdict FromScan(JsonObject? scan, string image)
    {
        const string Threshold = "no critical finding that has a fix";
        if (scan?["matches"] is not JsonArray matches || (string?)scan["source"]?["target"]?["userInput"] != image)
        {
            return new("vulnerabilities", Outcome.Unknown, "no scan of the pinned image", Threshold);
        }
        // One vulnerability can be listed under its CVE and under an advisory: it counts once, with the worst of both.
        var findings = matches.OfType<JsonObject>().Select(Read).GroupBy(f => (f.Id, f.Component)).Select(same => (
            same.Key.Id,
            same.Key.Component,
            Severity: same.MinBy(f => Rank(f.Severity)).Severity,
            Fixed: same.Any(f => f.Fixed),
            Exploited: same.Any(f => f.Exploited))).ToList();
        var counts = string.Join(", ", findings.GroupBy(f => f.Severity).OrderBy(g => Rank(g.Key))
            .Select(g => $"{g.Key} {g.Count()} ({g.Count(f => f.Fixed)} with a fix)"));
        var named = string.Concat(findings.Where(f => f.Severity is "Critical" or "High" || f.Exploited).OrderBy(f => Rank(f.Severity))
            .Select(f => $"; {f.Severity}: {f.Id} {f.Component}{(f.Exploited ? " (known to be exploited)" : "")}{(f.Fixed ? " (has a fix)" : "")}"));
        return new(
            "vulnerabilities",
            findings.Exists(f => f is { Severity: "Critical", Fixed: true }) ? Outcome.Failed : Outcome.Passed,
            (counts.Length == 0 ? "none" : counts) + named,
            Threshold);
    }

    private static (string Id, string Component, string Severity, bool Fixed, bool Exploited) Read(JsonObject match)
    {
        var found = match["vulnerability"];
        var id = (string?)found?["id"] ?? "";
        var cve = id.StartsWith("CVE-", StringComparison.Ordinal) ? id : (match["relatedVulnerabilities"] as JsonArray ?? [])
            .Select(related => (string?)related?["id"]).FirstOrDefault(related => related?.StartsWith("CVE-", StringComparison.Ordinal) == true);
        return (
            cve ?? id,
            $"{match["artifact"]?["name"]} {match["artifact"]?["version"]}",
            (string?)found?["severity"] ?? "Unknown",
            (string?)found?["fix"]?["state"] == "fixed",
            found?["knownExploited"] is JsonArray { Count: > 0 });
    }

    private static int Rank(string severity) => severity switch { "Critical" => 0, "High" => 1, "Medium" => 2, "Low" => 3, _ => 4 };

    private static JsonNode? Parse(string? text)
    {
        try
        {
            return string.IsNullOrWhiteSpace(text) ? null : JsonNode.Parse(text);
        }
        catch (JsonException)
        {
            return null;
        }
    }
}
