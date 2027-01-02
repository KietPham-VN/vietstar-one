using System.Diagnostics;
using System.Text.Json.Nodes;
using Vietstar.TestSupport;

namespace Vietstar.WorkflowTrial.Checks.Support;

public sealed record CommandResult(int ExitCode, string Output, string Error);

/// <summary>Runs the container command line. Arguments never hold a secret.</summary>
public static class Containers
{
    public static async Task<CommandResult> TryAsync(IReadOnlyList<string> arguments, CancellationToken ct)
    {
        using var process = Process.Start(TestContainerCli.Command(arguments)) ?? throw new InvalidOperationException("The container command could not be started.");
        var output = process.StandardOutput.ReadToEndAsync(ct);
        var error = process.StandardError.ReadToEndAsync(ct);
        await process.WaitForExitAsync(ct);
        return new(process.ExitCode, await output, await error);
    }

    public static async Task<string> RunAsync(IReadOnlyList<string> arguments, CancellationToken ct)
    {
        var result = await TryAsync(arguments, ct);
        return result.ExitCode == 0
            ? result.Output.Trim()
            : throw new InvalidOperationException($"Container command '{arguments[0]}' failed ({result.ExitCode}): {result.Error.Trim()}");
    }

    public static async Task<JsonObject> InspectAsync(string container, CancellationToken ct) =>
        JsonNode.Parse(await RunAsync(["container", "inspect", container], ct))!.AsArray()[0]!.AsObject();
}
