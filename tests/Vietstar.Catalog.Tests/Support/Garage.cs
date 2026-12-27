using System.Diagnostics;
using System.Globalization;
using System.Security.Cryptography;
using Amazon.Runtime;
using Amazon.S3;

namespace Vietstar.Catalog.Tests.Support;

/// <summary>
/// A disposable Garage node for the whole test run: the image pinned in <c>infra/config/images.json</c>, a loopback
/// S3 port, synthetic credentials generated here, and the <c>io.vietstar-one.purpose=migration-tests</c> label. It
/// is removed when the test process exits. Each test host gets its own bucket. Set
/// <c>VIETSTAR_TEST_S3_ENDPOINT</c>, <c>VIETSTAR_TEST_S3_ACCESS_KEY_ID</c> and
/// <c>VIETSTAR_TEST_S3_SECRET_ACCESS_KEY</c> to use an already running disposable node (whose key may create
/// buckets) instead. Never point these at the DEV or DEMO bucket.
/// </summary>
public sealed class Garage
{
    public const string Image = "dxflrs/garage:v2.6.0@sha256:4b5a318fc9fe2fbec5d3af590eeafe05d83492e6411266fa0b9e215c20264013";
    public const string Region = "garage";
    private static readonly Lazy<Task<Garage>> Shared = new(StartAsync);

    private Garage(Uri endpoint, string accessKeyId, string secretAccessKey)
    {
        Endpoint = endpoint;
        AccessKeyId = accessKeyId;
        SecretAccessKey = secretAccessKey;
    }

    public Uri Endpoint { get; }
    public string AccessKeyId { get; }
    public string SecretAccessKey { get; }

    public static Task<Garage> InstanceAsync() => Shared.Value;

    /// <summary>A new, empty bucket for one test.</summary>
    public async Task<string> CreateBucketAsync()
    {
        var name = "t-" + Guid.CreateVersion7().ToString("N", CultureInfo.InvariantCulture)[..24];
        using var client = Client();
        await client.PutBucketAsync(name).ConfigureAwait(false);
        return name;
    }

    public AmazonS3Client Client() => new(
        new BasicAWSCredentials(AccessKeyId, SecretAccessKey),
        new AmazonS3Config
        {
            ServiceURL = Endpoint.ToString(),
            AuthenticationRegion = Region,
            ForcePathStyle = true,
            RequestChecksumCalculation = RequestChecksumCalculation.WHEN_REQUIRED,
            ResponseChecksumValidation = ResponseChecksumValidation.WHEN_REQUIRED,
        });

    private static async Task<Garage> StartAsync()
    {
        var endpoint = Environment.GetEnvironmentVariable("VIETSTAR_TEST_S3_ENDPOINT");
        if (!string.IsNullOrEmpty(endpoint))
        {
            return new Garage(
                new Uri(endpoint),
                Environment.GetEnvironmentVariable("VIETSTAR_TEST_S3_ACCESS_KEY_ID") ?? throw new InvalidOperationException("VIETSTAR_TEST_S3_ACCESS_KEY_ID"),
                Environment.GetEnvironmentVariable("VIETSTAR_TEST_S3_SECRET_ACCESS_KEY") ?? throw new InvalidOperationException("VIETSTAR_TEST_S3_SECRET_ACCESS_KEY"));
        }

        var name = $"vietstar-catalog-tests-{Environment.ProcessId}-{RandomNumberGenerator.GetHexString(6, lowercase: true)}";
        var directory = Directory.CreateTempSubdirectory(name);
        var config = Path.Combine(directory.FullName, "garage.toml");
        await File.WriteAllTextAsync(config, """
            metadata_dir = "/tmp/meta"
            data_dir = "/tmp/data"
            db_engine = "sqlite"
            replication_factor = 1
            rpc_bind_addr = "127.0.0.1:3901"
            rpc_public_addr = "127.0.0.1:3901"

            [s3_api]
            s3_region = "garage"
            api_bind_addr = "0.0.0.0:3900"
            """).ConfigureAwait(false);
        try
        {
            // The pinned Garage image has no /etc directory. The rootless runtime
            // creates the mount point when it attaches the read-only config.
            string[] mount = ContainerCli == "podman"
                ? ["--mount", $"type=bind,source={config},target=/etc/garage.toml,readonly"]
                : [];
            var image = ContainerCli == "podman" ? $"docker.io/{Image}" : Image;
            // The RPC secret is passed to create through the process environment.
            await DockerAsync(["create", "--name", name, "--label", "io.vietstar-one.purpose=migration-tests",
                "-e", "GARAGE_RPC_SECRET", "-p", "127.0.0.1::3900", .. mount, image],
                new Dictionary<string, string> { ["GARAGE_RPC_SECRET"] = RandomNumberGenerator.GetHexString(64, lowercase: true) })
                .ConfigureAwait(false);
            AppDomain.CurrentDomain.ProcessExit += (_, _) => Remove(name);
            if (mount.Length == 0)
            {
                await DockerAsync(["cp", config, $"{name}:/etc/garage.toml"]).ConfigureAwait(false);
            }
            await DockerAsync(["start", name]).ConfigureAwait(false);
        }
        finally
        {
            directory.Delete(recursive: true);
        }

        var node = await RetryAsync(async () => (await DockerAsync(["exec", name, "/garage", "node", "id", "-q"]).ConfigureAwait(false)).Split('@')[0].Trim())
            .ConfigureAwait(false);
        await DockerAsync(["exec", name, "/garage", "layout", "assign", "-z", "dc1", "-c", "1G", node]).ConfigureAwait(false);
        await DockerAsync(["exec", name, "/garage", "layout", "apply", "--version", "1"]).ConfigureAwait(false);
        var accessKey = "GK" + RandomNumberGenerator.GetHexString(24, lowercase: true);
        var secretKey = RandomNumberGenerator.GetHexString(64, lowercase: true);
        // The secret goes through standard input, never a command line.
        await DockerAsync(["exec", "-i", name, "/garage", "json-api", "ImportKey", "-"],
            input: $$"""{"accessKeyId":"{{accessKey}}","secretAccessKey":"{{secretKey}}","name":"catalog-tests"}""").ConfigureAwait(false);
        await DockerAsync(["exec", name, "/garage", "key", "allow", "--create-bucket", "catalog-tests"]).ConfigureAwait(false);
        var port = (await DockerAsync(["port", name, "3900/tcp"]).ConfigureAwait(false)).Trim().Split('\n')[0].Trim();
        // S5332: the throwaway Garage container publishes plain http on a local port.
#pragma warning disable S5332
        var garage = new Garage(new Uri($"http://{port}"), accessKey, secretKey);
#pragma warning restore S5332
        // The S3 API answers once the layout is live.
        await RetryAsync(async () =>
        {
            using var client = garage.Client();
            await client.ListBucketsAsync().ConfigureAwait(false);
            return true;
        }).ConfigureAwait(false);
        return garage;
    }

    private static async Task<T> RetryAsync<T>(Func<Task<T>> attempt)
    {
        for (var tries = 0; tries < 40; tries++)
        {
            try
            {
                return await attempt().ConfigureAwait(false);
            }
#pragma warning disable CA1031 // Garage answers with assorted errors until its layout is live; the last attempt throws.
            catch (Exception)
            {
                await Task.Delay(250).ConfigureAwait(false);
            }
#pragma warning restore CA1031
        }
        return await attempt().ConfigureAwait(false);
    }

    private static string ContainerCli =>
        Environment.GetEnvironmentVariable("VIETSTAR_TEST_CONTAINER_RUNTIME") == "podman" ? "podman" : "docker";

    private static void Remove(string name)
    {
        try
        {
            // S4036: the tests run the developer's or the CI runner's docker from PATH, as every task does.
#pragma warning disable S4036
            using var process = Process.Start(new ProcessStartInfo(ContainerCli, ["rm", "-f", "-v", name])
            {
                RedirectStandardOutput = true,
                RedirectStandardError = true,
            });
#pragma warning restore S4036
            process?.WaitForExit(30_000);
        }
        catch (InvalidOperationException)
        {
            // Docker is not available: nothing to remove.
        }
    }

    private static async Task<string> DockerAsync(
        IReadOnlyList<string> arguments, IReadOnlyDictionary<string, string>? environment = null, string? input = null)
    {
        // S4036: the tests run the developer's or the CI runner's docker from PATH, as every task does.
#pragma warning disable S4036
        var start = new ProcessStartInfo(ContainerCli, arguments)
        {
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            RedirectStandardInput = input is not null,
        };
#pragma warning restore S4036
        foreach (var (key, value) in environment ?? new Dictionary<string, string>())
        {
            start.Environment[key] = value;
        }
        using var process = Process.Start(start) ?? throw new InvalidOperationException($"{ContainerCli} could not be started");
        if (input is not null)
        {
            await process.StandardInput.WriteAsync(input).ConfigureAwait(false);
            process.StandardInput.Close();
        }
        var output = process.StandardOutput.ReadToEndAsync();
        var error = process.StandardError.ReadToEndAsync();
        await process.WaitForExitAsync().ConfigureAwait(false);
        if (process.ExitCode != 0)
        {
            throw new InvalidOperationException($"{ContainerCli} {arguments[0]} failed ({process.ExitCode}): {(await error.ConfigureAwait(false)).Trim()}");
        }
        return await output.ConfigureAwait(false);
    }
}
