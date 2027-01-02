using System.Text.Json.Nodes;

namespace Vietstar.WorkflowTrial.Checks.StopOne;

/// <summary>One component of the image, its licence, and the page that states the licence when the bill of materials does not.</summary>
public sealed record Component(string Name, string Version, string Licence, string? Source, Outcome Outcome);

/// <summary>
/// The image's components from its SPDX bill of materials, with the licences <c>licences.json</c> adds: which licences are
/// free to use, the SPDX name of a licence given in words, and components whose licence the bill does not give, each
/// with its exact version and the page that states the licence.
/// </summary>
public static class Inventory
{
    private static readonly HashSet<string> Operators = new(["AND", "OR", "WITH"], StringComparer.Ordinal);

    public static IReadOnlyList<Component> Components(JsonObject? sbom, string licences)
    {
        var known = JsonNode.Parse(licences)!;
        var free = known["free"]!.AsArray().Select(name => (string)name!).ToHashSet(StringComparer.Ordinal);
        var names = known["names"]!.AsObject().ToDictionary(pair => pair.Key, pair => (string)pair.Value!, StringComparer.Ordinal);
        var resolved = known["components"]!.AsArray()
            .Where(entry => Uri.TryCreate((string?)entry!["source"], UriKind.Absolute, out _))
            .ToDictionary(entry => ((string)entry!["name"]!, (string)entry["version"]!), entry => ((string)entry!["licence"]!, (string)entry["source"]!));
        var texts = (sbom?["hasExtractedLicensingInfos"] as JsonArray ?? []).OfType<JsonObject>()
            .ToLookup(info => (string?)info["licenseId"] ?? "", info => (string?)info["extractedText"] ?? "");

        return [.. (sbom?["packages"] as JsonArray ?? []).OfType<JsonObject>()
            .Where(package => (string?)package["primaryPackagePurpose"] != "CONTAINER")
            .Select(package => Read(package))
            .Distinct()
            .OrderBy(c => c.Name, StringComparer.Ordinal).ThenBy(c => c.Version, StringComparer.Ordinal)];

        Component Read(JsonObject package)
        {
            var name = (string?)package["name"] ?? "";
            var version = (string?)package["versionInfo"] ?? "";
            var stated = Stated(package);
            var ids = Identifiers(stated);
            if (Judge(ids) != Outcome.Passed && resolved.TryGetValue((name, version), out var found))
            {
                return new(name, version, found.Item1, found.Item2, Judge(Identifiers(found.Item1)));
            }
            return new(name, version, ids.Count == 0 ? "none stated" : stated, null, Judge(ids));
        }

        // Every licence an expression names must be free to use: stricter than "OR" allows, so such a component is resolved by hand.
        Outcome Judge(IReadOnlyList<string> ids)
        {
            if (ids.Count == 0 || ids.Any(id => id.StartsWith("LicenseRef-", StringComparison.Ordinal)))
            {
                return Outcome.Unknown;
            }
            return ids.All(free.Contains) ? Outcome.Passed : Outcome.Failed;
        }

        List<string> Identifiers(string expression) => [.. expression
            .Split([' ', '(', ')'], StringSplitOptions.RemoveEmptyEntries)
            .Where(word => !Operators.Contains(word))
            .Select(id => texts[id].Select(text => names.GetValueOrDefault(text.Trim())).FirstOrDefault(name => name is not null) ?? id)];
    }

    private static string Stated(JsonObject package) =>
        new[] { (string?)package["licenseConcluded"], (string?)package["licenseDeclared"] }
            .FirstOrDefault(licence => !string.IsNullOrWhiteSpace(licence) && licence is not ("NOASSERTION" or "NONE")) ?? "";
}
