using System.Diagnostics;
using System.Globalization;
using System.Net;
using System.Net.Http.Headers;
using System.Security.Cryptography;
using System.Text;
using System.Xml;
using Vietstar.TestSupport;

namespace Vietstar.WorkflowTrial.Checks.Support;

public sealed record FlowableOptions(string Image, int MemoryMiB, TrialTimings Timings);

/// <summary>What the kernel accounts to the engine's container.</summary>
public sealed record CgroupReading(long CurrentBytes, long PeakBytes, long AnonBytes, long CpuMicroseconds, long? MaxBytes);

/// <summary>
/// One disposable Flowable engine: the pinned image, without privileges, capabilities, mounts or published ports, on an
/// internal container network that holds only it and the tests' PostgreSQL. Its settings, with random synthetic
/// passwords, are copied into the container as a file. There is deliberately no fallback to the host's network, which
/// would let the engine reach everything the host reaches.
/// </summary>
public sealed class FlowableServer : IAsyncDisposable
{
    public const string Image = "flowable/flowable-rest:8.0.0@sha256:708dfa32f27b93180bb6e7a30684d881d995fe257f5b8413e14b20a55c25672d";
    public const string Label = "io.vietstar-one.purpose=workflow-trial";

    /// <summary>The container of the tests' PostgreSQL, which joins the engine's network.</summary>
    public const string DatabaseContainerVariable = "VIETSTAR_TRIAL_DATABASE_CONTAINER";
    public const string DatabaseAlias = "trial-postgres";

    private const int Port = 8080;
    private const string ConfigurationFolder = "/data";
    private const string ConfigurationFile = "trial.properties";
    private static readonly TimeSpan GiveUpAfter = TimeSpan.FromMinutes(4);
    private readonly HttpClient _http = new() { Timeout = TimeSpan.FromSeconds(10) };

    private FlowableServer(string name, NetworkCredential credential, EngineDatabase database)
    {
        Name = name;
        Credential = credential;
        Database = database;
        AppDomain.CurrentDomain.ProcessExit += RemoveAtExit;
    }

    /// <summary>The name of the container and of its network.</summary>
    public string Name { get; }

    /// <summary>The engine's only administrator.</summary>
    public NetworkCredential Credential { get; }

    public EngineDatabase Database { get; }

    /// <summary>The engine's address on its own network; it changes with a restart.</summary>
    public Uri Url { get; private set; } = null!;

    /// <summary>From the start of the container to the first healthy answer to the administrator.</summary>
    public TimeSpan ReadyAfter { get; private set; }

    public static string DatabaseContainer => Environment.GetEnvironmentVariable(DatabaseContainerVariable) is { Length: > 0 } container
        ? container
        : throw new InvalidOperationException($"{DatabaseContainerVariable} names the container of the PostgreSQL in {TestDatabase.Variable}: the engine reaches it on a network of their own.");

    public static async Task<FlowableServer> StartAsync(FlowableOptions options, CancellationToken ct)
    {
        var suffix = RandomNumberGenerator.GetHexString(8, lowercase: true);
        var database = await EngineDatabase.CreateAsync($"trial_engine_{suffix}", ct);
        var server = new FlowableServer($"vietstar-workflow-trial-{suffix}", new("trial-admin", RandomNumberGenerator.GetHexString(32, lowercase: true)), database);
        try
        {
            await Containers.RunAsync(["network", "create", "--internal", "--label", Label, server.Name], ct);
            await Containers.RunAsync(["network", "connect", "--alias", DatabaseAlias, server.Name, DatabaseContainer], ct);
            var memory = $"{options.MemoryMiB}m";
            await Containers.RunAsync(
                [
                    "create", "--name", server.Name, "--label", Label, "--network", server.Name,
                    "--cap-drop=ALL", "--security-opt=no-new-privileges", "--memory", memory, "--memory-swap", memory,
                    "--env", $"SPRING_CONFIG_ADDITIONAL_LOCATION=file:{ConfigurationFolder}/{ConfigurationFile}",
                    // In place of the image's -Xmx512M: the heap follows the container's limit.
                    "--env", "JAVA_OPTS=-XX:MaxRAMPercentage=60",
                    options.Image,
                ],
                ct);
            await server.CopyConfigurationAsync(options.Timings, ct);
            await server.StartAgainAsync(ct);
            return server;
        }
        catch
        {
            await server.DisposeAsync();
            throw;
        }
    }

    /// <summary>Starts the stopped container on the same database and waits until it answers.</summary>
    public async Task StartAgainAsync(CancellationToken ct)
    {
        var watch = Stopwatch.StartNew();
        await Containers.RunAsync(["start", Name], ct);
        var address = await Containers.RunAsync(["container", "inspect", "--format", "{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}", Name], ct);
        // S5332: plain http between this process and a throwaway container, on a network that holds nothing else.
#pragma warning disable S5332
        Url = new Uri($"http://{address}:{Port}/flowable-rest/");
#pragma warning restore S5332
        while (!await IsHealthyAsync(ct))
        {
            if (watch.Elapsed > GiveUpAfter)
            {
                throw new InvalidOperationException($"The engine did not answer within {GiveUpAfter}. Its log ends with:\n{string.Join('\n', (await LogsAsync(ct)).Split('\n').TakeLast(40))}");
            }
            await Task.Delay(250, ct);
        }
        ReadyAfter = watch.Elapsed;
    }

    public Task StopAsync(CancellationToken ct) => Containers.RunAsync(["stop", Name], ct);

    /// <summary>The container's output, without the two passwords should it ever hold one.</summary>
    public async Task<string> LogsAsync(CancellationToken ct)
    {
        var logs = await Containers.TryAsync(["logs", Name], ct);
        return (logs.Output + logs.Error).Replace(Credential.Password, "***", StringComparison.Ordinal).Replace(Database.Password, "***", StringComparison.Ordinal);
    }

    public async Task<CgroupReading> ReadAsync(CancellationToken ct)
    {
        const string Script = "cd /sys/fs/cgroup && cat memory.current memory.peak memory.max && grep '^anon ' memory.stat && grep '^usage_usec ' cpu.stat";
        var lines = (await Containers.RunAsync(["exec", Name, "sh", "-c", Script], ct)).Split('\n');
        return new(Number(lines[0]), Number(lines[1]), Number(lines[3]), Number(lines[4]), lines[2].Trim() == "max" ? null : Number(lines[2]));

        static long Number(string line) => long.Parse(line.Trim().Split(' ')[^1], CultureInfo.InvariantCulture);
    }

    /// <summary>A request with the given credential, or with none.</summary>
    public async Task<HttpResponseMessage> GetAsync(string path, NetworkCredential? credential, CancellationToken ct)
    {
        using var request = new HttpRequestMessage(HttpMethod.Get, new Uri(Url, path));
        if (credential is not null)
        {
            request.Headers.Authorization = new AuthenticationHeaderValue("Basic", Convert.ToBase64String(Encoding.UTF8.GetBytes($"{credential.UserName}:{credential.Password}")));
        }
        return await _http.SendAsync(request, ct);
    }

    public async ValueTask DisposeAsync()
    {
        AppDomain.CurrentDomain.ProcessExit -= RemoveAtExit;
        _http.Dispose();
        foreach (var command in Removal)
        {
            await Containers.TryAsync(command, CancellationToken.None);
        }
        await Database.DisposeAsync();
    }

    private string[][] Removal => [["rm", "-f", "-v", Name], ["network", "disconnect", "-f", Name, DatabaseContainer], ["network", "rm", Name]];

    private void RemoveAtExit(object? sender, EventArgs e)
    {
        foreach (var command in Removal)
        {
            using var process = Process.Start(TestContainerCli.Command(command));
            process?.WaitForExit(30_000);
        }
    }

    private async Task<bool> IsHealthyAsync(CancellationToken ct)
    {
        try
        {
            using var response = await GetAsync("actuator/health", Credential, ct);
            return response.IsSuccessStatusCode;
        }
        catch (HttpRequestException)
        {
            return false; // Not listening yet.
        }
        catch (TaskCanceledException) when (!ct.IsCancellationRequested)
        {
            return false; // Not answering yet.
        }
    }

    private async Task CopyConfigurationAsync(TrialTimings timings, CancellationToken ct)
    {
        var folder = Directory.CreateTempSubdirectory(Name);
        try
        {
            if (!OperatingSystem.IsWindows())
            {
                File.SetUnixFileMode(folder.FullName, UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute);
            }
            var file = Path.Combine(folder.FullName, ConfigurationFile);
            await File.WriteAllTextAsync(file, Configuration(timings), ct);
            await Containers.RunAsync(["cp", file, $"{Name}:{ConfigurationFolder}/{ConfigurationFile}"], ct);
        }
        finally
        {
            folder.Delete(recursive: true);
        }
    }

    private string Configuration(TrialTimings timings) => $"""
        server.port={Port}
        spring.datasource.url=jdbc:postgresql://{DatabaseAlias}:5432/{Database.Name}
        spring.datasource.username={Database.Name}
        spring.datasource.password={Database.Password}
        spring.datasource.hikari.minimumIdle=1
        spring.datasource.hikari.maximumPoolSize=8
        flowable.rest.app.admin.user-id={Credential.UserName}
        flowable.rest.app.admin.password={Credential.Password}
        flowable.rest.app.create-demo-definitions=false
        flowable.rest.app.swagger-docs-enabled=false
        rest.variables.allow.serializable=false
        management.endpoints.web.exposure.include=health
        flowable.history-level=audit
        flowable.process.async.executor.reset-expired-jobs-interval={XmlConvert.ToString(timings.LockReset)}
        flowable.process.async.executor.async-job-lock-time={XmlConvert.ToString(timings.InternalJobLock)}
        flowable.process.async.executor.timer-lock-time={XmlConvert.ToString(timings.InternalJobLock)}
        flowable.process.async.executor.default-timer-job-acquire-wait-time=PT1S
        flowable.process.async.executor.default-async-job-acquire-wait-time=PT1S

        """;
}
