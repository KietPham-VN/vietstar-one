using System.Diagnostics;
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

    private KeycloakServer(Uri url, string username, string password)
    {
        Url = url;
        Username = username;
        Password = password;
    }

    public Uri Url { get; }
    public string Username { get; }
    public string Password { get; }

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
                Environment.GetEnvironmentVariable("VIETSTAR_TEST_KEYCLOAK_ADMIN_PASSWORD") ?? throw new InvalidOperationException("VIETSTAR_TEST_KEYCLOAK_ADMIN_PASSWORD"));
        }

        var name = $"vietstar-identity-tests-{Environment.ProcessId}-{RandomNumberGenerator.GetHexString(6, lowercase: true)}";
        var username = "test-admin";
        var password = RandomNumberGenerator.GetHexString(32, lowercase: true);
        var directory = Directory.CreateTempSubdirectory(name);
        if (!OperatingSystem.IsWindows())
        {
            File.SetUnixFileMode(directory.FullName, UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute);
        }
        var config = Path.Combine(directory.FullName, "keycloak.conf");
        await File.WriteAllTextAsync(config, $"bootstrap-admin-username={username}\nbootstrap-admin-password={password}\n").ConfigureAwait(false);
        try
        {
            await DockerAsync(["create", "--name", name, "--label", "io.vietstar-one.purpose=migration-tests",
                // The realms send mail to the tests' SMTP sink on the host.
                "--add-host", "host.docker.internal:host-gateway",
                "-p", "127.0.0.1::8080", Image,
                "--config-file=/opt/keycloak/conf/vietstar-test.conf", "start-dev", "--http-port", "8080",
                // As in production: imported legacy Argon2id hashes are verified without rehashing.
                "--spi-password-hashing--argon2--memory=19456",
                "--spi-password-hashing--argon2--iterations=2",
                "--spi-password-hashing--argon2--parallelism=1"]).ConfigureAwait(false);
            AppDomain.CurrentDomain.ProcessExit += (_, _) => Remove(name);
            // Copied into the container (UID 1000 must read it), then removed from the host.
            await DockerAsync(["cp", config, $"{name}:/opt/keycloak/conf/vietstar-test.conf"]).ConfigureAwait(false);
            await DockerAsync(["start", name]).ConfigureAwait(false);
        }
        finally
        {
            directory.Delete(recursive: true);
        }

        var port = (await DockerAsync(["port", name, "8080/tcp"]).ConfigureAwait(false)).Trim().Split('\n')[0].Trim();
        var server = new KeycloakServer(new Uri($"http://{port}/"), username, password);
        using var http = new HttpClient { Timeout = TimeSpan.FromSeconds(5) };
        var deadline = DateTime.UtcNow.AddMinutes(3);
        while (true)
        {
            try
            {
                using var response = await http.GetAsync(new Uri(server.Url, "realms/master/.well-known/openid-configuration")).ConfigureAwait(false);
                if (response.IsSuccessStatusCode)
                {
                    return server;
                }
            }
            catch (HttpRequestException)
            {
            }
            catch (TaskCanceledException)
            {
            }
            if (DateTime.UtcNow > deadline)
            {
                throw new InvalidOperationException($"The test Keycloak {name} did not start within 3 minutes.");
            }
            await Task.Delay(1000).ConfigureAwait(false);
        }
    }

    private static void Remove(string name)
    {
        try
        {
            using var process = Process.Start(new ProcessStartInfo("docker", ["rm", "-f", "-v", name])
            {
                RedirectStandardOutput = true,
                RedirectStandardError = true,
            });
            process?.WaitForExit(30_000);
        }
        catch (InvalidOperationException)
        {
        }
    }

    private static async Task<string> DockerAsync(IReadOnlyList<string> arguments)
    {
        var start = new ProcessStartInfo("docker", arguments) { RedirectStandardOutput = true, RedirectStandardError = true };
        using var process = Process.Start(start) ?? throw new InvalidOperationException("docker could not be started");
        var output = process.StandardOutput.ReadToEndAsync();
        var error = process.StandardError.ReadToEndAsync();
        await process.WaitForExitAsync().ConfigureAwait(false);
        if (process.ExitCode != 0)
        {
            throw new InvalidOperationException($"docker {arguments[0]} failed ({process.ExitCode}): {(await error.ConfigureAwait(false)).Trim()}");
        }
        return await output.ConfigureAwait(false);
    }
}
