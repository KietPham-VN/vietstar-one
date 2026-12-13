namespace Vietstar.Admin;

/// <summary>
/// sync-permissions, bootstrap-admin, recover-admin and reconcile-keycloak. They are provided by the identity
/// module and wired here when it is integrated; until then this build refuses them rather than pretending.
/// </summary>
internal static class AdminIdentityCommands
{
    private static readonly string[] Commands = ["sync-permissions", "bootstrap-admin", "recover-admin", "reconcile-keycloak"];

    public static Task<int> RunAsync(AdminOptions options, string connectionString)
    {
        ArgumentNullException.ThrowIfNull(options);
        _ = connectionString;
        if (!Commands.Contains(options.Command, StringComparer.Ordinal))
        {
            throw new ArgumentException(AdminOptions.Usage);
        }
        throw new InvalidOperationException($"{options.Command} is not available in this build: the identity module is not integrated yet");
    }
}
