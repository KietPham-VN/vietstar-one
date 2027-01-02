using System.Diagnostics;
using System.Globalization;
using System.Net;
using System.Text.Json.Nodes;
using Npgsql;
using Vietstar.TestSupport;
using Vietstar.WorkflowTrial.Checks.Support;

namespace Vietstar.WorkflowTrial.Checks;

/// <summary>Is the engine usable at all: on PostgreSQL 18, within its limits, closed to everyone but its administrator.</summary>
[Collection(SharedEngine.Name)]
public sealed class EngineChecks(EngineFixture engine)
{
    private const long MiB = 1024 * 1024;
    private static readonly string[] ApiRoots =
    [
        "service/repository/deployments", "external-job-api/jobs", "cmmn-api/cmmn-repository/deployments", "dmn-api/dmn-repository/deployments",
        "event-registry-api/event-registry-repository/deployments", "app-api/app-repository/deployments", "idm-api/users",
    ];

    private static CancellationToken Ct => TestContext.Current.CancellationToken;
    private FlowableServer Server => engine.Server;

    [Fact]
    public async Task the_engine_creates_its_schema_on_postgresql_18_and_starts_again_on_it()
    {
        const string Schema = "SELECT value_ FROM act_ge_property WHERE name_ = 'schema.version'";
        var version = await Server.Database.ReadAsync("SELECT current_setting('server_version_num')", Ct);
        var created = await Server.Database.ReadAsync(Schema, Ct);

        await Server.StopAsync(Ct);
        await Server.StartAgainAsync(Ct);

        var again = await Server.Database.ReadAsync(Schema, Ct);
        var errors = (await Server.LogsAsync(Ct)).Split('\n').Count(line => line.Contains(" ERROR ", StringComparison.Ordinal));
        Evidence.Require(
            Evidence.StopOne,
            "postgresql-18",
            $"server {version}; schema {created}; after a restart {again}; {errors} errors in the log",
            "server 18; the schema of 8.0.0 twice; no error",
            version.StartsWith("18", StringComparison.Ordinal) && created.StartsWith("8.0.0", StringComparison.Ordinal) && again == created && errors == 0);
    }

    [Fact]
    public async Task the_default_administrator_does_not_exist()
    {
        var published = await StatusAsync("service/repository/deployments", new("rest-admin", "test"));
        var own = await StatusAsync("service/repository/deployments", Server.Credential);

        Evidence.Require(Evidence.StopOne, "default-administrator", $"published password {published:D}; own {own:D}", "401 and 200", (published, own) is (HttpStatusCode.Unauthorized, HttpStatusCode.OK));
    }

    [Fact]
    public async Task no_demo_process_is_deployed()
    {
        using var response = await Server.GetAsync("service/repository/process-definitions", Server.Credential, Ct);
        var total = (int?)JsonNode.Parse(await response.Content.ReadAsStringAsync(Ct))!["total"];

        Evidence.Require(Evidence.StopOne, "demo-processes", $"{total}", "0", total == 0);
    }

    [Fact]
    public async Task every_endpoint_asks_for_credentials()
    {
        var open = new List<string>();
        foreach (var path in (string[])[.. ApiRoots, "", "actuator", "actuator/health", "actuator/env", "docs/", "service/management/engine", "nothing-here"])
        {
            var status = await StatusAsync(path, null);
            if (status is not (HttpStatusCode.Unauthorized or HttpStatusCode.Forbidden))
            {
                open.Add($"{path} {status:D}");
            }
        }

        Evidence.Require(Evidence.StopOne, "credentials-required", open.Count == 0 ? "no open endpoint" : string.Join("; ", open), "401 or 403 everywhere", open.Count == 0);
    }

    [Fact]
    public async Task only_health_is_exposed_by_the_actuator()
    {
        var open = new List<string>();
        foreach (var name in (string[])["beans", "configprops", "env", "flowable", "heapdump", "info", "loggers", "mappings", "metrics", "threaddump"])
        {
            if (await StatusAsync($"actuator/{name}", Server.Credential) is var status && status != HttpStatusCode.NotFound)
            {
                open.Add($"{name} {status:D}");
            }
        }
        var health = await StatusAsync("actuator/health", Server.Credential);

        Evidence.Require(
            Evidence.StopOne,
            "actuator",
            $"health {health:D}; others: {(open.Count == 0 ? "none" : string.Join(", ", open))}",
            "health only, also for the administrator",
            health == HttpStatusCode.OK && open.Count == 0);
    }

    [Fact]
    public async Task what_one_credential_opens_is_recorded()
    {
        var open = new List<string>();
        foreach (var path in ApiRoots)
        {
            if (await StatusAsync(path, Server.Credential) == HttpStatusCode.OK)
            {
                open.Add(path.Split('/')[0]);
            }
        }

        Assert.Contains("service", open);
        Evidence.Write(Evidence.StopOne, "risk-one-credential", $"opens {string.Join(", ", open)}; deploying a model runs its code in the engine", "recorded", null);
    }

    [Fact]
    public async Task the_engine_role_can_open_only_its_own_database()
    {
        await using var application = await TestDatabase.CreateAsync(Ct);
        await EngineDatabase.CloseOtherDatabasesAsync(Ct);

        await using var connection = new NpgsqlConnection(Server.Database.ConnectionString(application.Name));
        var refused = await Record.ExceptionAsync(() => connection.OpenAsync(Ct)) as PostgresException;
        var databases = await EngineDatabase.ReadServerAsync(
            $"SELECT string_agg(datname, ',') FROM pg_database WHERE datallowconn AND has_database_privilege('{Server.Database.Name}', datname, 'CONNECT')", Ct);

        Evidence.Require(
            Evidence.StopOne,
            "own-database-only",
            $"application database: {refused?.SqlState ?? "opened"}; may open: {(databases == Server.Database.Name ? "its own" : databases)}",
            "42501; its own only",
            refused?.SqlState == PostgresErrorCodes.InsufficientPrivilege && databases == Server.Database.Name);
    }

    [Fact]
    public async Task the_engine_role_is_not_superuser_and_cannot_create_databases()
    {
        var rights = await EngineDatabase.ReadServerAsync(
            "SELECT concat_ws(',', CASE WHEN rolsuper THEN 'superuser' END, CASE WHEN rolcreatedb THEN 'createdb' END, CASE WHEN rolcreaterole THEN 'createrole' END, "
            + $"CASE WHEN rolreplication THEN 'replication' END, CASE WHEN rolbypassrls THEN 'bypassrls' END) FROM pg_roles WHERE rolname = '{Server.Database.Name}'", Ct);

        Evidence.Require(Evidence.StopOne, "role-rights", rights.Length == 0 ? "none" : rights, "none", rights.Length == 0);
    }

    [Fact]
    public async Task the_memory_limit_is_in_force()
    {
        var limit = (await Server.ReadAsync(Ct)).MaxBytes;

        Evidence.Require(Evidence.StopOne, "memory-limit", $"{limit / MiB} MiB", $"{EngineFixture.MemoryMiB} MiB", limit == EngineFixture.MemoryMiB * MiB);
    }

    [Fact]
    public async Task the_engine_clock_is_within_one_second()
    {
        // The Date header has whole seconds: the moment it changes is the start of that second on the engine's clock.
        var first = await DateAsync();
        var engineAhead = TimeSpan.MaxValue;
        for (var watch = Stopwatch.StartNew(); engineAhead == TimeSpan.MaxValue && watch.Elapsed < TimeSpan.FromSeconds(5);)
        {
            if (await DateAsync() is var date && date != first)
            {
                engineAhead = date - DateTimeOffset.UtcNow;
            }
        }
        var database = DateTimeOffset.Parse(await Server.Database.ReadAsync("SELECT to_char(clock_timestamp() AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"')", Ct), CultureInfo.InvariantCulture);
        var databaseAhead = database - DateTimeOffset.UtcNow;

        Evidence.Require(
            Evidence.StopOne,
            "clock-skew",
            string.Create(CultureInfo.InvariantCulture, $"engine {engineAhead.TotalMilliseconds:F0} ms, PostgreSQL {databaseAhead.TotalMilliseconds:F0} ms"),
            "within 1000 ms of the tests",
            engineAhead.Duration() < TimeSpan.FromSeconds(1) && databaseAhead.Duration() < TimeSpan.FromSeconds(1));
    }

    [Fact]
    public async Task the_idle_engine_stays_within_its_limits_and_leaves_nothing_behind()
    {
        // A server of its own, with the default timings and an empty database: the slowest start, and a peak no other check adds to.
        var server = await FlowableServer.StartAsync(new(FlowableServer.Image, EngineFixture.MemoryMiB, TrialTimings.Default), Ct);
        await using (server)
        {
            var readings = new List<CgroupReading>();
            var connections = 0;
            for (var watch = Stopwatch.StartNew(); watch.Elapsed < TimeSpan.FromSeconds(60);)
            {
                await Task.Delay(TimeSpan.FromSeconds(5), Ct);
                readings.Add(await server.ReadAsync(Ct));
                connections = Math.Max(connections, int.Parse(
                    await EngineDatabase.ReadServerAsync($"SELECT count(*) FROM pg_stat_activity WHERE usename = '{server.Database.Name}'", Ct), CultureInfo.InvariantCulture));
            }
            const double Share = 0.8;
            var limit = Share * EngineFixture.MemoryMiB;
            var (idle, peak, last) = (readings.Max(r => r.CurrentBytes) / (double)MiB, readings[^1].PeakBytes / (double)MiB, readings[^1]);
            (string Criterion, string Measured, string Threshold, bool Passed)[] rows =
            [
                ("ready-seconds", Text($"{server.ReadyAfter.TotalSeconds:F1} s, with an empty database"), "≤ 90 s", server.ReadyAfter <= TimeSpan.FromSeconds(90)),
                ("idle-memory", Text($"{idle:F0} MiB, of which the process {last.AnonBytes / MiB} MiB"), Text($"≤ {limit:F0} MiB for 60 s after ready"), idle <= limit),
                ("peak-memory", Text($"{peak:F0} MiB, file cache included"), Text($"≤ {limit:F0} MiB since the start"), peak <= limit),
                ("connections", Text($"{connections}"), "1 to 10", connections is >= 1 and <= 10),
            ];
            foreach (var row in rows)
            {
                Evidence.Write(Evidence.StopOne, row.Criterion, row.Measured, row.Threshold, row.Passed);
            }
            Evidence.Write(Evidence.StopOne, "idle-cpu", Text($"{(last.CpuMicroseconds - readings[0].CpuMicroseconds) / 1e6:F2} s of CPU in 55 s idle"), "recorded", null);
            Assert.Empty(rows.Where(row => !row.Passed).Select(row => $"{row.Criterion}: {row.Measured}; required: {row.Threshold}"));
        }

        var left = (await Containers.RunAsync(["ps", "-aq", "--filter", $"name={server.Name}"], Ct)) + (await Containers.RunAsync(["network", "ls", "-q", "--filter", $"name={server.Name}"], Ct))
            + await EngineDatabase.ReadServerAsync($"SELECT (SELECT count(*) FROM pg_database WHERE datname = '{server.Database.Name}') + (SELECT count(*) FROM pg_roles WHERE rolname = '{server.Database.Name}')", Ct);
        Evidence.Require(Evidence.StopOne, "removal", left == "0" ? "nothing left" : left, "no container, network, database or role", left == "0");

        static string Text(FormattableString text) => text.ToString(CultureInfo.InvariantCulture);
    }

    private async Task<HttpStatusCode> StatusAsync(string path, NetworkCredential? credential)
    {
        using var response = await Server.GetAsync(path, credential, Ct);
        return response.StatusCode;
    }

    private async Task<DateTimeOffset> DateAsync()
    {
        using var response = await Server.GetAsync("actuator/health", null, Ct);
        return response.Headers.Date ?? throw new InvalidOperationException("The engine sent no Date header.");
    }
}
