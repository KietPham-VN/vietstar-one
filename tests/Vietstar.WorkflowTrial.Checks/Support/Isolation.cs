using System.Globalization;
using System.Text.Json.Nodes;

namespace Vietstar.WorkflowTrial.Checks.Support;

/// <summary>Reads what a container engine and the kernel report about a container, so that the rules can be checked on planted bad answers too.</summary>
public static class Isolation
{
    private const string ListenState = "0A";

    /// <summary>What is wrong with a container that should have no privilege, no mount, no secret and one network of its own.</summary>
    /// <param name="inspected">The container engine's description of the container.</param>
    /// <param name="processStatus"><c>/proc/1/status</c> read inside the container: what is in force, whatever was configured.</param>
    /// <param name="network">The only network the container may have.</param>
    /// <param name="secrets">Values that must not appear in the description.</param>
    public static IReadOnlyList<string> Problems(JsonObject inspected, string processStatus, string network, IReadOnlyCollection<string> secrets)
    {
        var host = inspected["HostConfig"]!;
        var status = processStatus.Split('\n').Select(line => line.Split(':', 2)).Where(pair => pair.Length == 2)
            .ToDictionary(pair => pair[0], pair => pair[1].Trim(), StringComparer.Ordinal);
        var networks = inspected["NetworkSettings"]?["Networks"]?.AsObject().Select(pair => pair.Key) ?? [];
        var description = inspected.ToJsonString();
        (bool Wrong, string Problem)[] rules =
        [
            ((bool?)host["Privileged"] != false, "privileged"),
            (Names(host["CapAdd"]).Count > 0, "capabilities added"),
            (!Names(host["CapDrop"]).Contains("ALL", StringComparer.OrdinalIgnoreCase), "capabilities not dropped"),
            (inspected["Mounts"] is not JsonArray { Count: 0 }, "mounts"),
            ((string?)host["NetworkMode"] != network || !networks.SequenceEqual([network]), "network"),
            ((string?)host["PidMode"] is not (null or "" or "private"), "PidMode"),
            ((string?)host["IpcMode"] is not (null or "" or "private"), "IpcMode"),
            (host["PortBindings"] is JsonObject { Count: > 0 }, "published ports"),
            (secrets.Any(secret => description.Contains(secret, StringComparison.Ordinal)), "secret"),
            (status.GetValueOrDefault("Uid", "0").StartsWith('0', StringComparison.Ordinal), "root"),
            (status.GetValueOrDefault("CapEff", "missing").Trim('0').Length > 0, "effective capabilities"),
            (status.GetValueOrDefault("NoNewPrivs") != "1", "new privileges"),
        ];
        return [.. rules.Where(rule => rule.Wrong).Select(rule => rule.Problem)];
    }

    /// <summary>The TCP ports of <c>/proc/net/tcp</c> and <c>/proc/net/tcp6</c> that listen on more than loopback.</summary>
    public static IReadOnlyList<int> ListeningPorts(string kernelTable) => [.. kernelTable.Split('\n')
        .Select(line => line.Split(' ', StringSplitOptions.RemoveEmptyEntries))
        .Where(fields => fields.Length > 3 && fields[3] == ListenState)
        .Select(fields => fields[1].Split(':'))
        .Where(address => !IsLoopback(address[0]))
        .Select(address => int.Parse(address[1], NumberStyles.HexNumber, CultureInfo.InvariantCulture))
        .Distinct()
        .Order()];

    // Addresses are printed as little-endian 32-bit words: 127.x.y.z ends in 7F, also when mapped into IPv6.
    private static bool IsLoopback(string address) =>
        address == "00000000000000000000000001000000"
        || (address.EndsWith("7F", StringComparison.Ordinal) && (address.Length == 8 || address.StartsWith("0000000000000000FFFF0000", StringComparison.Ordinal)));

    private static List<string> Names(JsonNode? list) => [.. (list as JsonArray ?? []).Select(name => (string)name!)];
}
