using System.Text;
using System.Text.Json.Nodes;
using Vietstar.WorkflowTrial.Checks.StopOne;
using Vietstar.WorkflowTrial.Checks.Support;

namespace Vietstar.WorkflowTrial.Checks;

/// <summary>
/// The last step of the workflow-trial job: reads what the run left and fails unless every criterion of the first stop
/// passed. Run on its own, without evidence, it fails: nothing measured is nothing passed.
/// </summary>
[Trait("Category", "Verdict")]
public sealed class StopOneVerdict
{
    [Fact]
    public void every_criterion_of_the_first_stop_passed()
    {
        var evidence = Evidence.Read(Evidence.StopOne);
        var sbom = Evidence.Read("sbom.spdx.json");
        var licences = File.ReadAllText(Path.Combine(AppContext.BaseDirectory, "StopOne", "licences.json"));
        var verdicts = Gate.Evaluate(evidence, sbom, Evidence.Read("scan.json"), licences, FlowableServer.Image, Evidence.Commit);
        var risks = Gate.Risks(evidence, Evidence.Commit);

        Evidence.WriteJson("stop1-verdict.json", new JsonObject
        {
            ["commit"] = Evidence.Commit,
            ["image"] = FlowableServer.Image,
            ["passed"] = verdicts.All(v => v.Outcome == Outcome.Passed),
            ["criteria"] = new JsonArray([.. verdicts.Select(v => new JsonObject { ["criterion"] = v.Criterion, ["outcome"] = v.Outcome.ToString(), ["measured"] = v.Measured, ["threshold"] = v.Threshold })]),
            ["risks"] = new JsonArray([.. risks.Select(r => new JsonObject { ["risk"] = r.Criterion, ["measured"] = r.Measured })]),
            ["components"] = new JsonArray([.. Inventory.Components(sbom is null ? null : JsonNode.Parse(sbom) as JsonObject, licences)
                .Select(c => new JsonObject { ["name"] = c.Name, ["version"] = c.Version, ["licence"] = c.Licence, ["source"] = c.Source, ["outcome"] = c.Outcome.ToString() })]),
        });
        Summarize(verdicts, risks);

        Assert.Empty(verdicts.Where(v => v.Outcome != Outcome.Passed).Select(v => $"{v.Outcome}: {v.Criterion}: {v.Measured}; required: {v.Threshold}"));
    }

    private static void Summarize(IReadOnlyList<Verdict> verdicts, IReadOnlyList<Verdict> risks)
    {
        if (Environment.GetEnvironmentVariable("GITHUB_STEP_SUMMARY") is not { Length: > 0 } summary)
        {
            return;
        }
        var text = new StringBuilder("## Workflow engine trial, first stop\n\n| Criterion | Result | Measured | Required |\n|---|---|---|---|\n");
        foreach (var row in verdicts.Concat(risks))
        {
            text.Append("| ").Append(row.Criterion).Append(" | ").Append(row.Threshold == "recorded" ? "Recorded risk" : row.Outcome)
                .Append(" | ").Append(row.Measured.Replace("|", "\\|", StringComparison.Ordinal)).Append(" | ").Append(row.Threshold).Append(" |\n");
        }
        File.AppendAllText(summary, text.ToString());
    }
}
