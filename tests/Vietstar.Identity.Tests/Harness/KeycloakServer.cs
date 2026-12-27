using System.Diagnostics;
using System.Globalization;
using System.Security.Cryptography;

namespace Vietstar.Identity.Tests.Harness;

/// <summary>
/// The Keycloak the identity tests create their disposable realms on. With <c>VIETSTAR_TEST_KEYCLOAK_URL</c> (and the
/// synthetic admin in <c>VIETSTAR_TEST_KEYCLOAK_ADMIN_USERNAME</c> / <c>_PASSWORD</c>) an already running disposable
/// Keycloak is used. Otherwise one container is started for the test run: the pinned Keycloak 26.8.2 image, a
/// loopback port, the production Argon2 parameters, a random synthetic bootstrap administrator written to an
/// owner-only <c>keycloak.conf</c> read through the documented <c>--config-file</c> option (never the environment or
/// a command line), the <c>io.vietstar-one.purpose=migration-tests</c> label, and removal when the process exits.
/// Never point the variables at a DEV or DEMO Keycloak.
/// </summary>
public sealed class KeycloakServer
{
    public const string Image = "quay.io/keycloak/keycloak:26.8.2@sha256:b12c63c23040beff917078db3d32acfefae21383dc96362cd4b47dd7a9e3ec43";
    private static readonly Lazy<Task<KeycloakServer>> Shared = new(StartAsync);
    private static KeycloakServer? _current;

    private KeycloakServer(Uri url, string username, string password, string hostAlias)
    {
        Url = url;
        Username = username;
        Password = password;
        HostAlias = hostAlias;
    }

    public Uri Url { get; }
    public string Username { get; }
    public string Password { get; }

    /// <summary>
    /// The name under which Keycloak reaches the tests' listeners on loopback (SMTP sink, back-channel logout):
    /// <c>host.docker.internal</c> with Docker Desktop; <c>127.0.0.1</c> on Linux, where the container shares the
    /// host's network (host.docker.internal would be the bridge address, which loopback listeners do not answer).
    /// </summary>
    public string HostAlias { get; }

    /// <summary>The started server; <see cref="InstanceAsync"/> must have completed first.</summary>
    public static KeycloakServer Current => _current ?? throw new InvalidOperationException("The test Keycloak has not been started.");

    public static async Task<KeycloakServer> InstanceAsync() => _current = await Shared.Value.ConfigureAwait(false);

    private static async Task<KeycloakServer> StartAsync()
    {
        var configured = Environment.GetEnvironmentVariable("VIETSTAR_TEST_KEYCLOAK_URL");
        if (!string.IsNullOrWhiteSpace(configured))
        {
            return new KeycloakServer(
                new Uri(configured.TrimEnd('/') + "/"),
                Environment.GetEnvironmentVariable("VIETSTAR_TEST_KEYCLOAK_ADMIN_USERNAME") ?? throw new InvalidOperationException("VIETSTAR_TEST_KEYCLOAK_ADMIN_USERNAME"),
                Environment.GetEnvironmentVariable("VIETSTAR_TEST_KEYCLOAK_ADMIN_PASSWORD") ?? throw new InvalidOperationException("VIETSTAR_TEST_KEYCLOAK_ADMIN_PASSWORD"),
                Environment.GetEnvironmentVariable("VIETSTAR_TEST_KEYCLOAK_HOST_ALIAS") ?? "host.docker.internal");
        }

        var name = $"vietstar-identity-tests-{Environment.ProcessId}-{RandomNumberGenerator.GetHexString(6, lowercase: true)}";
        var username = "test-admin";
        var password = RandomNumberGenerator.GetHexString(32, lowercase: true);
        var directory = Directory.CreateTempSubdirectory(name);
        if (!OperatingSystem.IsWindows())
        {
            File.SetUnixFileMode(directory.FullName, UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute);
        }
        var config = Path.Combine(directory.FullName, "vietstar-test.conf");
        // Docker Desktop forwards host.docker.internal to the host's loopback; plain Docker on Linux does not.
        var hostNetwork = OperatingSystem.IsLinux();
        var port = hostNetwork ? IdentityHost.FreePort() : 8080;
        await File.WriteAllTextAsync(config, $"bootstrap-admin-username={username}\nbootstrap-admin-password={password}\n").ConfigureAwait(false);
        try
        {
            string[] network = hostNetwork
                ? ["--network", "host"]
                : ["--add-host", "host.docker.internal:host-gateway", "-p", $"127.0.0.1::{port}"];
            await DockerAsync(["create", "--name", name, "--label", "io.vietstar-one.purpose=migration-tests", .. network, Image,
                "--config-file=/opt/keycloak/conf/vietstar-test.conf", "start-dev",
                // Loopback only, also with the host's network.
                "--http-host", hostNetwork ? "127.0.0.1" : "0.0.0.0", "--http-port", port.ToString(CultureInfo.InvariantCulture),
                // As in production: imported legacy Argon2id hashes are verified without rehashing.
                "--spi-password-hashing--argon2--memory=19456",
                "--spi-password-hashing--argon2--iterations=2",
                "--spi-password-hashing--argon2--parallelism=1"]).ConfigureAwait(false);
            AppDomain.CurrentDomain.ProcessExit += (_, _) => Remove(name);
            // Copied into the container (UID 1000 must read it), then removed from the host.
            await DockerAsync(["cp", config, $"{name}:/opt/keycloak/conf/"]).ConfigureAwait(false);
            await DockerAsync(["start", name]).ConfigureAwait(false);
        }
        finally
        {
            directory.Delete(recursive: true);
        }

        var address = hostNetwork
            ? $"127.0.0.1:{port}"
            : (await DockerAsync(["port", name, "8080/tcp"]).ConfigureAwait(false)).Trim().Split('\n')[0].Trim();
        // S5332: the throwaway Keycloak container publishes plain http on a local port.
#pragma warning disable S5332
        var server = new KeycloakServer(new Uri($"http://{address}/"), username, password, hostNetwork ? "127.0.0.1" : "host.docker.internal");
#pragma warning restore S5332
        await WaitUntilReadyAsync(server, name).ConfigureAwait(false);
        return server;
    }

    private static async Task WaitUntilReadyAsync(KeycloakServer server, string name)
    {
        using var http = new HttpClient { Timeout = TimeSpan.FromSeconds(5) };
        var deadline = DateTime.UtcNow.AddMinutes(3);
        while (true)
        {
            try
            {
                using var response = await http.GetAsync(new Uri(server.Url, "realms/master/.well-known/openid-configuration")).ConfigureAwait(false);
                if (response.IsSuccessStatusCode)
                {
                    return;
                }
            }
            catch (HttpRequestException)
            {
                // Not listening yet: retry until the deadline.
            }
            catch (TaskCanceledException)
            {
                // Not answering yet: retry until the deadline.
            }
            if (DateTime.UtcNow > deadline)
            {
                throw new InvalidOperationException($"The test Keycloak {name} did not start within 3 minutes.");
            }
            await Task.Delay(1000).ConfigureAwait(false);
        }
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

    private static async Task<string> DockerAsync(IReadOnlyList<string> arguments)
    {
        // S4036: the tests run the developer's or the CI runner's docker from PATH, as every task does.
#pragma warning disable S4036
        var start = new ProcessStartInfo(ContainerCli, arguments) { RedirectStandardOutput = true, RedirectStandardError = true };
#pragma warning restore S4036
        using var process = Process.Start(start) ?? throw new InvalidOperationException($"{ContainerCli} could not be started");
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
