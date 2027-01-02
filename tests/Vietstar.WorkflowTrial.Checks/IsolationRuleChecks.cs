using System.Text.Json.Nodes;
using Vietstar.WorkflowTrial.Checks.Support;

namespace Vietstar.WorkflowTrial.Checks;

/// <summary>The isolation rules find what they are meant to find: each test plants one fault in the answer of a well-configured container.</summary>
public sealed class IsolationRuleChecks
{
    private const string Hardened = "Name:\tjava\nUid:\t100\t100\t100\t100\nCapInh:\t0000000000000000\nCapPrm:\t0000000000000000\nCapEff:\t0000000000000000\nCapBnd:\t0000000000000000\nNoNewPrivs:\t1\n";

    [Fact]
    public void a_hardened_container_has_no_problem() => Assert.Empty(Problems(_ => { }));

    [Fact]
    public void a_privileged_container_is_reported() => Assert.Contains("privileged", Problems(c => Host(c)["Privileged"] = true));

    [Fact]
    public void an_added_capability_is_reported() => Assert.Contains("capabilities added", Problems(c => Host(c)["CapAdd"] = new JsonArray("NET_ADMIN")));

    [Fact]
    public void capabilities_that_were_not_dropped_are_reported() => Assert.Contains("capabilities not dropped", Problems(c => Host(c)["CapDrop"] = null));

    [Fact]
    public void a_mounted_engine_socket_is_reported() => Assert.Contains("mounts", Problems(c =>
        c["Mounts"] = new JsonArray(new JsonObject { ["Source"] = "/var/run/docker.sock", ["Destination"] = "/var/run/docker.sock" })));

    [Theory]
    [InlineData("host")]
    [InlineData("bridge")]
    public void another_network_is_reported(string mode) => Assert.Contains("network", Problems(c => Host(c)["NetworkMode"] = mode));

    [Fact]
    public void a_second_network_is_reported() => Assert.Contains("network", Problems(c => c["NetworkSettings"]!["Networks"]!["bridge"] = new JsonObject()));

    [Theory]
    [InlineData("PidMode")]
    [InlineData("IpcMode")]
    public void a_namespace_of_the_host_is_reported(string mode) => Assert.Contains(mode, Problems(c => Host(c)[mode] = "host"));

    [Fact]
    public void a_published_port_is_reported() => Assert.Contains("published ports", Problems(c =>
        Host(c)["PortBindings"] = new JsonObject { ["8080/tcp"] = new JsonArray(new JsonObject { ["HostPort"] = "8080" }) }));

    [Fact]
    public void a_secret_in_the_environment_is_reported() => Assert.Contains("secret", Problems(c => c["Config"]!["Env"] = new JsonArray("PASSWORD=s3cret-value")));

    [Fact]
    public void a_secret_in_the_arguments_is_reported() => Assert.Contains("secret", Problems(c => c["Args"] = new JsonArray("--password=s3cret-value")));

    [Theory]
    [InlineData("Uid:\t100\t100\t100\t100", "Uid:\t0\t0\t0\t0", "root")]
    [InlineData("CapEff:\t0000000000000000", "CapEff:\t00000000a80425fb", "effective capabilities")]
    [InlineData("NoNewPrivs:\t1", "NoNewPrivs:\t0", "new privileges")]
    [InlineData("NoNewPrivs:\t1", "", "new privileges")]
    public void what_the_kernel_reports_counts_more_than_the_configuration(string was, string becomes, string problem) =>
        Assert.Contains(problem, Isolation.Problems(Container(), Hardened.Replace(was, becomes, StringComparison.Ordinal), "trial", ["s3cret-value"]));

    [Fact]
    public void listening_ports_leave_out_loopback_and_open_connections()
    {
        const string Table = """
              sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode
               0: 00000000:1F90 00000000:0000 0A 00000000:00000000 00:00000000 00000000   100        0 1 1
               1: 0100007F:1538 00000000:0000 0A 00000000:00000000 00:00000000 00000000   100        0 2 1
               2: 0B00007F:9C41 00000000:0000 0A 00000000:00000000 00:00000000 00000000     0        0 3 1
               3: 0200A8C0:0016 0300A8C0:D431 01 00000000:00000000 00:00000000 00000000     0        0 4 1
              sl  local_address                         remote_address                        st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode
               0: 00000000000000000000000000000000:0016 00000000000000000000000000000000:0000 0A 00000000:00000000 00:00000000 00000000     0        0 5 1
               1: 00000000000000000000000001000000:0019 00000000000000000000000000000000:0000 0A 00000000:00000000 00:00000000 00000000     0        0 6 1
               2: 0000000000000000FFFF00000100007F:1F91 00000000000000000000000000000000:0000 0A 00000000:00000000 00:00000000 00000000     0        0 7 1
            """;

        Assert.Equal([22, 8080], Isolation.ListeningPorts(Table));
    }

    private static IReadOnlyList<string> Problems(Action<JsonObject> fault)
    {
        var container = Container();
        fault(container);
        return Isolation.Problems(container, Hardened, "trial", ["s3cret-value"]);
    }

    private static JsonNode Host(JsonObject container) => container["HostConfig"]!;

    private static JsonObject Container() => new()
    {
        ["Args"] = new JsonArray(),
        ["Mounts"] = new JsonArray(),
        ["Config"] = new JsonObject { ["Env"] = new JsonArray("PATH=/bin"), ["Cmd"] = null, ["Entrypoint"] = new JsonArray("/entrypoint.sh") },
        ["HostConfig"] = new JsonObject
        {
            ["Privileged"] = false,
            ["CapAdd"] = null,
            ["CapDrop"] = new JsonArray("ALL"),
            ["NetworkMode"] = "trial",
            ["PidMode"] = "",
            ["IpcMode"] = "private",
            ["PortBindings"] = new JsonObject(),
        },
        ["NetworkSettings"] = new JsonObject { ["Networks"] = new JsonObject { ["trial"] = new JsonObject() } },
    };
}
