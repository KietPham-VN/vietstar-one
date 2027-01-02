using System.Globalization;
using Vietstar.WorkflowTrial.Checks.Support;

namespace Vietstar.WorkflowTrial.Checks;

/// <summary>
/// The isolation that is in force, observed from inside and outside the running container. Deploying a model means
/// running its code there, so what the container can reach is what a model can reach.
/// </summary>
[Collection(SharedEngine.Name)]
public sealed class IsolationChecks(EngineFixture engine)
{
    private const string OrdinaryNetwork = "bridge";
    private const string InternetAddress = "1.1.1.1";
    private const string CloudMetadata = "169.254.169.254";
    private const int PostgreSql = 5432;

    private static CancellationToken Ct => TestContext.Current.CancellationToken;
    private FlowableServer Server => engine.Server;

    [Fact]
    public async Task the_container_has_no_privilege_mount_or_secret()
    {
        var problems = Isolation.Problems(
            await Containers.InspectAsync(Server.Name, Ct),
            await Containers.RunAsync(["exec", Server.Name, "cat", "/proc/1/status"], Ct),
            Server.Name,
            [Server.Credential.Password, Server.Database.Password]);

        Evidence.Require(
            Evidence.StopOne,
            "container-hardening",
            problems.Count == 0 ? "no problem" : string.Join(", ", problems),
            "not root, no capability, no new privileges, no mount, one network of its own, no secret in its description",
            problems.Count == 0);
    }

    [Fact]
    public async Task nothing_is_published_on_the_host()
    {
        var published = await Containers.RunAsync(["port", Server.Name], Ct);
        var listening = Isolation.ListeningPorts(await Containers.RunAsync(["exec", Server.Name, "cat", "/proc/net/tcp", "/proc/net/tcp6"], Ct));

        Evidence.Require(
            Evidence.StopOne,
            "published-ports",
            $"published: {(published.Length == 0 ? "none" : published)}; listening in the container: {string.Join(", ", listening)}",
            "none; 8080 only",
            published.Length == 0 && listening.SequenceEqual([8080]));
    }

    [Fact]
    public async Task the_engine_reaches_its_database_and_nothing_outside()
    {
        // Without this, a runner without a network would make the isolation look perfect.
        Assert.True(await OrdinaryContainerOpensAsync(OrdinaryNetwork, InternetAddress, 443), "An ordinary container cannot reach the internet: the probe proves nothing here.");
        Assert.True(await SucceedsAsync([.. Ordinary(OrdinaryNetwork, "nslookup"), "example.com"]), "An ordinary container cannot resolve a name: the probe proves nothing here.");
        Assert.True(await EngineOpensAsync(FlowableServer.DatabaseAlias, PostgreSql), "The engine cannot reach its own database.");
        var others = await OtherNetworksAsync();
        Assert.NotEmpty(others);
        foreach (var (name, address) in others)
        {
            Assert.True(await OrdinaryContainerOpensAsync(name, address, PostgreSql), $"A container on {name} cannot reach PostgreSQL there: the probe proves nothing here.");
        }

        var reached = new List<string>();
        foreach (var (name, address, port) in (IEnumerable<(string, string, int)>)
            [("internet", InternetAddress, 443), ("cloud metadata", CloudMetadata, 80), .. others.Select(other => ("PostgreSQL on the job's network", other.Address, PostgreSql))])
        {
            if (await EngineOpensAsync(address, port))
            {
                reached.Add(name);
            }
        }
        if (await SucceedsAsync(["exec", Server.Name, "nslookup", "example.com"]))
        {
            reached.Add("public names");
        }

        Evidence.Require(
            Evidence.StopOne,
            "way-out",
            reached.Count == 0 ? "its database only" : $"also {string.Join(", ", reached)}",
            "its database only: no internet, no name resolution, no cloud metadata, no other container network",
            reached.Count == 0);
    }

    [Fact]
    public async Task a_container_outside_the_network_cannot_reach_the_engine()
    {
        Assert.True(await OrdinaryContainerOpensAsync(Server.Name, Server.Url.Host, Server.Url.Port), "A container on the engine's own network cannot reach it: the probe proves nothing here.");

        var reachedFrom = new List<string>();
        var networks = (string[])[OrdinaryNetwork, .. (await OtherNetworksAsync()).Select(other => other.Name)];
        foreach (var network in networks)
        {
            if (await OrdinaryContainerOpensAsync(network, Server.Url.Host, Server.Url.Port))
            {
                reachedFrom.Add(network);
            }
        }

        Evidence.Require(
            Evidence.StopOne,
            "way-in",
            reachedFrom.Count == 0 ? $"closed from {networks.Length} other networks" : $"open from {string.Join(", ", reachedFrom)}",
            "closed from every other container network",
            reachedFrom.Count == 0);
    }

    [Fact]
    public async Task what_the_engine_can_reach_on_the_host_is_recorded()
    {
        Assert.SkipUnless(OperatingSystem.IsLinux(), "The host's sockets are read from /proc.");
        var gateway = await Containers.RunAsync(["network", "inspect", "--format", "{{range .IPAM.Config}}{{.Gateway}}{{end}}", Server.Name], Ct);
        Assert.True(System.Net.IPAddress.TryParse(gateway, out _), $"The network has no gateway to probe: '{gateway}'.");
        var listening = Isolation.ListeningPorts(await File.ReadAllTextAsync("/proc/net/tcp", Ct) + await File.ReadAllTextAsync("/proc/net/tcp6", Ct));
        var open = new List<int>();
        foreach (var port in listening)
        {
            if (await EngineOpensAsync(gateway, port))
            {
                open.Add(port);
            }
        }

        Assert.NotEmpty(listening);

        Evidence.Write(
            Evidence.StopOne,
            "risk-host-ports",
            $"{open.Count} of {listening.Count} host ports that listen on every address: {string.Join(", ", open)}",
            "recorded",
            null);
    }

    private static async Task<IReadOnlyList<(string Name, string Address)>> OtherNetworksAsync()
    {
        var networks = (await Containers.InspectAsync(FlowableServer.DatabaseContainer, Ct))["NetworkSettings"]!["Networks"]!.AsObject();
        return [.. networks.Where(pair => !pair.Key.StartsWith("vietstar-workflow-trial-", StringComparison.Ordinal)).Select(pair => (pair.Key, (string)pair.Value!["IPAddress"]!))];
    }

    private Task<bool> EngineOpensAsync(string host, int port) => SucceedsAsync(["exec", Server.Name, "nc", .. Probe(host, port)]);

    private static Task<bool> OrdinaryContainerOpensAsync(string network, string host, int port) => SucceedsAsync([.. Ordinary(network, "nc"), .. Probe(host, port)]);

    private static string[] Ordinary(string network, string command) =>
        ["run", "--rm", "--label", FlowableServer.Label, "--network", network, "--cap-drop=ALL", "--security-opt=no-new-privileges", "--memory=64m", "--entrypoint", command, FlowableServer.Image];

    private static string[] Probe(string host, int port) => ["-z", "-w", "3", host, port.ToString(CultureInfo.InvariantCulture)];

    // 1 is the probe's own "no". No such command is not an answer, and neither is a stopped container, for which the
    // container engine exits with 1 too.
    private static async Task<bool> SucceedsAsync(IReadOnlyList<string> command)
    {
        var result = await Containers.TryAsync(command, Ct);
        var answered = result.ExitCode is 0 or 1 && !result.Error.Contains("daemon", StringComparison.OrdinalIgnoreCase);
        return answered ? result.ExitCode == 0 : throw new InvalidOperationException($"The probe did not run ({result.ExitCode}): {result.Error.Trim()}");
    }
}
