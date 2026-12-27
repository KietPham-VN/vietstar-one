using System.Diagnostics;

namespace Vietstar.TestSupport;

/// <summary>Builds commands for disposable test containers on the selected local engine.</summary>
public static class TestContainerCli
{
    public static bool IsPodman => Environment.GetEnvironmentVariable("VIETSTAR_TEST_CONTAINER_RUNTIME") == "podman";

    public static ProcessStartInfo Command(IReadOnlyList<string> arguments)
    {
        // S4036: test fixtures use the runner's installed container CLI from PATH.
#pragma warning disable S4036
        return new ProcessStartInfo(IsPodman ? "podman" : "docker", IsPodman ? ["--remote=false", .. arguments] : arguments)
        {
            RedirectStandardOutput = true,
            RedirectStandardError = true,
        };
#pragma warning restore S4036
    }
}
