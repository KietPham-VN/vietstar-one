using System.Text.Json.Nodes;
using Vietstar.WorkflowTrial.Checks.StopOne;

namespace Vietstar.WorkflowTrial.Checks;

/// <summary>The decision of the first stop, on written evidence: no engine and no container.</summary>
public sealed class GateChecks
{
    private const string Image = "example/engine:1@sha256:aa";
    private const string Commit = "c1";

    private const string Licences = """
        {
          "free": ["Apache-2.0", "MIT", "GPL-2.0-only", "Classpath-exception-2.0", "LicenseRef-Public-Domain"],
          "components": [
            { "name": "resolved", "version": "1.0", "licence": "MIT", "source": "https://example.org/resolved/1.0" },
            { "name": "unsourced", "version": "1.0", "licence": "MIT", "source": "" }
          ]
        }
        """;

    public static TheoryData<string> MeasuredCriteria => [.. Gate.Measured];

    [Fact]
    public void all_evidence_present_and_within_limits_passes()
    {
        var verdicts = Evaluate();

        Assert.Equal([.. Gate.Measured, "licences", "vulnerabilities"], verdicts.Select(v => v.Criterion));
        Assert.All(verdicts, v => Assert.Equal(Outcome.Passed, v.Outcome));
    }

    [Theory]
    [MemberData(nameof(MeasuredCriteria))]
    public void a_missing_criterion_is_unknown_and_blocks(string criterion)
    {
        var evidence = Evidence();
        evidence.Remove(evidence.Single(row => (string?)row!["criterion"] == criterion));

        Assert.Equal(Outcome.Unknown, Evaluate(evidence: evidence.ToJsonString()).Single(v => v.Criterion == criterion).Outcome);
    }

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData("[]")]
    [InlineData("not json")]
    public void evidence_that_cannot_be_read_is_unknown(string? evidence)
    {
        var verdicts = Evaluate(evidence: evidence);

        Assert.All(Gate.Measured, c => Assert.Equal(Outcome.Unknown, verdicts.Single(v => v.Criterion == c).Outcome));
    }

    [Theory]
    [InlineData("commit", "c0")]
    [InlineData("class", "model")]
    [InlineData("class", "source")]
    public void evidence_of_another_commit_or_class_is_unknown(string field, string value)
    {
        var evidence = Evidence();
        evidence[0]![field] = value;

        Assert.Equal(Outcome.Unknown, Evaluate(evidence: evidence.ToJsonString())[0].Outcome);
    }

    [Theory]
    [InlineData(false, Outcome.Failed)]
    [InlineData(null, Outcome.Unknown)]
    public void a_criterion_passes_only_when_its_evidence_says_so(bool? passed, Outcome expected)
    {
        var evidence = Evidence();
        evidence[0]!["passed"] = passed;

        Assert.Equal(expected, Evaluate(evidence: evidence.ToJsonString())[0].Outcome);
    }

    [Theory]
    [InlineData(false, true)]
    [InlineData(true, false)]
    public void a_later_pass_does_not_hide_a_failure_of_the_same_run(bool first, bool second)
    {
        var evidence = Evidence();
        evidence[0]!["passed"] = first;
        var again = evidence[0]!.DeepClone();
        again["passed"] = second;
        evidence.Add(again);

        Assert.Equal(Outcome.Failed, Evaluate(evidence: evidence.ToJsonString())[0].Outcome);
    }

    [Fact]
    public void a_recorded_risk_is_listed_and_decides_nothing()
    {
        var evidence = Evidence();
        evidence.Add(new JsonObject
        {
            ["criterion"] = "risk-open-door",
            ["class"] = "runtime",
            ["measured"] = "port 22",
            ["threshold"] = "recorded",
            ["passed"] = null,
            ["commit"] = Commit,
        });

        Assert.Equal(["risk-open-door"], Gate.Risks(evidence.ToJsonString(), Commit).Select(risk => risk.Criterion));
        Assert.DoesNotContain(Evaluate(evidence: evidence.ToJsonString()), v => v.Criterion == "risk-open-door" || v.Outcome != Outcome.Passed);
    }

    [Theory]
    [InlineData("Apache-2.0", Outcome.Passed)]
    [InlineData("MIT AND Apache-2.0", Outcome.Passed)]
    [InlineData("(GPL-2.0-only WITH Classpath-exception-2.0)", Outcome.Passed)]
    [InlineData("LicenseRef-Public-Domain", Outcome.Passed)]
    [InlineData("NOASSERTION", Outcome.Unknown)]
    [InlineData("NONE", Outcome.Unknown)]
    [InlineData("", Outcome.Unknown)]
    [InlineData(null, Outcome.Unknown)]
    [InlineData("LicenseRef-unexplained", Outcome.Unknown)]
    [InlineData("MIT AND LicenseRef-unexplained", Outcome.Unknown)]
    [InlineData("BUSL-1.1", Outcome.Failed)]
    [InlineData("Apache-2.0 AND BUSL-1.1", Outcome.Failed)]
    public void a_component_needs_a_known_licence_that_is_free_to_use(string? licence, Outcome expected) =>
        Assert.Equal(expected, Licence(Component("library", "1.0", licence)).Outcome);

    [Theory]
    [InlineData("resolved", "1.0", Outcome.Passed)]
    [InlineData("resolved", "1.1", Outcome.Unknown)]
    [InlineData("unsourced", "1.0", Outcome.Unknown)]
    public void a_resolution_counts_only_with_its_source_and_exact_version(string name, string version, Outcome expected) =>
        Assert.Equal(expected, Licence(Component(name, version, "NOASSERTION")).Outcome);

    [Fact]
    public void one_unknown_component_among_many_is_named()
    {
        var verdict = Licence(Component("a", "1", "MIT"), Component("lost", "2", "NOASSERTION"), Component("b", "3", "MIT"));

        Assert.Equal(Outcome.Unknown, verdict.Outcome);
        Assert.Contains("lost 2", verdict.Measured, StringComparison.Ordinal);
    }

    [Theory]
    [InlineData(null)]
    [InlineData("not json")]
    [InlineData("""{ "packages": [] }""")]
    public void a_missing_or_empty_inventory_is_unknown(string? sbom) =>
        Assert.Equal(Outcome.Unknown, Evaluate(sbom: sbom).Single(v => v.Criterion == "licences").Outcome);

    [Fact]
    public void a_missing_scan_or_a_scan_of_another_image_is_unknown()
    {
        string?[] scans = [null, "not json", "{}", Scan("example/engine:2@sha256:bb").ToJsonString()];

        Assert.All(scans, scan => Assert.Equal(Outcome.Unknown, Evaluate(scan: scan).Single(v => v.Criterion == "vulnerabilities").Outcome));
    }

    [Theory]
    [InlineData("Critical", "fixed", Outcome.Failed)]
    [InlineData("Critical", "not-fixed", Outcome.Passed)]
    [InlineData("High", "fixed", Outcome.Passed)]
    public void a_fixable_critical_finding_fails_and_every_other_critical_or_high_one_is_named(string severity, string state, Outcome expected)
    {
        var verdict = Evaluate(scan: Scan(Image, Finding("CVE-1", severity, state)).ToJsonString()).Single(v => v.Criterion == "vulnerabilities");

        Assert.Equal(expected, verdict.Outcome);
        Assert.Contains("CVE-1", verdict.Measured, StringComparison.Ordinal);
    }

    [Fact]
    public void one_vulnerability_under_two_names_counts_once_with_its_worst_severity()
    {
        var advisory = Finding("GHSA-1", "Critical", "fixed");
        advisory["relatedVulnerabilities"] = new JsonArray(new JsonObject { ["id"] = "CVE-1" });
        var verdict = Evaluate(scan: Scan(Image, Finding("CVE-1", "High", "not-fixed"), advisory, Finding("CVE-2", "Low", "fixed")).ToJsonString()).Single(v => v.Criterion == "vulnerabilities");

        Assert.Equal(Outcome.Failed, verdict.Outcome);
        Assert.StartsWith("Critical 1 (1 with a fix), Low 1 (1 with a fix); Critical: CVE-1 library 1.0", verdict.Measured, StringComparison.Ordinal);
    }

    [Fact]
    public void a_finding_known_to_be_exploited_is_marked()
    {
        var finding = Finding("CVE-1", "Critical", "unknown");
        finding["vulnerability"]!["knownExploited"] = new JsonArray(new JsonObject { ["cve"] = "CVE-1" });

        Assert.Contains("CVE-1 library 1.0 (known to be exploited)", Evaluate(scan: Scan(Image, finding).ToJsonString()).Single(v => v.Criterion == "vulnerabilities").Measured, StringComparison.Ordinal);
    }

    private static Verdict Licence(params JsonObject[] components) =>
        Evaluate(sbom: Sbom(components).ToJsonString()).Single(v => v.Criterion == "licences");

    private const string Default = "default";

    private static IReadOnlyList<Verdict> Evaluate(string? evidence = Default, string? sbom = Default, string? scan = Default) => Gate.Evaluate(
        evidence == Default ? Evidence().ToJsonString() : evidence,
        sbom == Default ? Sbom(Component("library", "1.0", "Apache-2.0")).ToJsonString() : sbom,
        scan == Default ? Scan(Image).ToJsonString() : scan,
        Licences,
        Image,
        Commit);

    private static JsonArray Evidence() => [.. Gate.Measured.Select(criterion => new JsonObject
    {
        ["criterion"] = criterion,
        ["class"] = "runtime",
        ["measured"] = "1",
        ["threshold"] = "1",
        ["passed"] = true,
        ["commit"] = Commit,
    })];

    private static JsonObject Sbom(params JsonObject[] components) => new()
    {
        ["packages"] = new JsonArray([
            // The image itself is listed as a package; it is not a component with a licence of its own.
            new JsonObject { ["name"] = "example/engine", ["versionInfo"] = "1", ["primaryPackagePurpose"] = "CONTAINER", ["licenseDeclared"] = "NOASSERTION" },
            .. components]),
    };

    private static JsonObject Component(string name, string version, string? licence) => new()
    {
        ["name"] = name,
        ["versionInfo"] = version,
        ["licenseConcluded"] = "NOASSERTION",
        ["licenseDeclared"] = licence,
    };

    private static JsonObject Scan(string image, params JsonObject[] findings) => new()
    {
        ["matches"] = new JsonArray([.. findings]),
        ["source"] = new JsonObject { ["target"] = new JsonObject { ["userInput"] = image } },
    };

    private static JsonObject Finding(string id, string severity, string state) => new()
    {
        ["vulnerability"] = new JsonObject { ["id"] = id, ["severity"] = severity, ["fix"] = new JsonObject { ["state"] = state, ["versions"] = new JsonArray("2.0") } },
        ["artifact"] = new JsonObject { ["name"] = "library", ["version"] = "1.0" },
    };
}
