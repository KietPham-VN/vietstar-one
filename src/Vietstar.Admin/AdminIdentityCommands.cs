using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Vietstar.Database;
using Vietstar.Hosting;
using Vietstar.Identity;
using Vietstar.Identity.Keycloak;
using Vietstar.Identity.Maintenance;
using Vietstar.Identity.Sessions;

namespace Vietstar.Admin;

/// <summary>
/// sync-permissions, bootstrap-admin, recover-admin and reconcile-keycloak, run as the maintenance principal through
/// the command pipeline. Keycloak owns passwords: <c>--password-stdin</c> reads a temporary password that is sent
/// only to Keycloak (changed at the next sign-in); without it the account receives the set-password email once the
/// worker provisions it.
/// </summary>
internal static class AdminIdentityCommands
{
    public static async Task<int> RunAsync(AdminOptions options, DatabaseOptions database)
    {
        ArgumentNullException.ThrowIfNull(options);
        if (options.Command is not ("sync-permissions" or "bootstrap-admin" or "recover-admin" or "reconcile-keycloak"))
        {
            throw new ArgumentException(AdminOptions.Usage);
        }
        var keycloak = KeycloakProvisioningOptions.FromEnvironment(HostSettings.Environment() == HostEnvironment.Production);
        if ((options.PasswordStdin || options.Command == "reconcile-keycloak") && keycloak is null)
        {
            throw new InvalidOperationException($"{options.Command}{(options.PasswordStdin ? " --password-stdin" : string.Empty)} needs Keycloak: set VIETSTAR_OIDC_AUTHORITY and VIETSTAR_KEYCLOAK_PROVISIONER_SECRET_FILE");
        }
        await using var services = Compose(database, keycloak);
        var cancellation = CancellationToken.None;
        switch (options.Command)
        {
            case "sync-permissions":
                var report = await IdentityMaintenance.SyncPermissionsAsync(services, cancellation).ConfigureAwait(false);
                Console.WriteLine($"permission catalog synchronized: {report.Upserted} upserted, {report.Deprecated} deprecated");
                return 0;
            case "bootstrap-admin":
                var username = options.Username ?? throw new ArgumentException("--username is required");
                var email = options.Email ?? throw new ArgumentException("--email is required");
                if (await IdentityMaintenance.ActiveAdministratorsAsync(services, cancellation).ConfigureAwait(false) > 0)
                {
                    Console.WriteLine("an active administrator already exists; nothing changed");
                    return 0;
                }
                var outcome = await IdentityMaintenance.BootstrapAdminAsync(
                    services, username, email, options.DisplayName ?? username, options.PasswordStdin ? Console.In : null, cancellation).ConfigureAwait(false);
                Console.WriteLine(outcome.CreatedUserId is { } created
                    ? $"administrator {username} created ({created}){NextStep(options)}"
                    : "an active administrator already exists; nothing changed");
                return 0;
            case "recover-admin":
                if (!options.Confirm)
                {
                    throw new ArgumentException(
                        "recover-admin signs the account out everywhere, makes it a global administrator and, with --password-stdin, sets a temporary Keycloak password; repeat with --confirm");
                }
                var account = options.Username ?? throw new ArgumentException("--username is required");
                var id = await IdentityMaintenance.RecoverAdminAsync(services, account, options.PasswordStdin ? Console.In : null, cancellation).ConfigureAwait(false);
                Console.WriteLine($"administrator {account} recovered ({id}){NextStep(options)}");
                return 0;
            default:
                return await ReconcileAsync(services, options.ImportLegacyPasswords, cancellation).ConfigureAwait(false);
        }
    }

    /// <summary>The pipeline and the identity module as the server composes them, without the web host.</summary>
    internal static ServiceProvider Compose(DatabaseOptions database, KeycloakProvisioningOptions? keycloak, Action<IServiceCollection>? inspect = null)
    {
        var services = new ServiceCollection();
        services.AddLogging(logging => logging.AddVietstarConsole().SetMinimumLevel(LogLevel.Warning));
        services.AddVietstarDatabase(database);
        services.AddMediator(options =>
        {
            options.ServiceLifetime = ServiceLifetime.Scoped;
            options.Assemblies = [typeof(IdentityModule)];
            // Literal array: the Mediator source generator reads it from the syntax. Its order is checked
            // against DatabaseServiceCollectionExtensions.PipelineBehaviors by the host tests.
            options.PipelineBehaviors =
            [
                typeof(Vietstar.Database.Pipeline.ValidationBehavior<,>),
                typeof(Vietstar.Database.Pipeline.CommandTransactionBehavior<,>),
                typeof(Vietstar.Database.Pipeline.QueryBehavior<,>),
            ];
        });
        services.AddIdentityModule(new SessionOptions());
        if (keycloak is not null)
        {
            services.AddIdentityProvisioning(keycloak);
        }
        inspect?.Invoke(services);
        return services.BuildServiceProvider(new ServiceProviderOptions { ValidateScopes = true, ValidateOnBuild = true });
    }

    private static string NextStep(AdminOptions options) => options.PasswordStdin
        ? "; sign in with the temporary password and choose a new one at Keycloak"
        : "; the set-password email is sent once the worker provisions the account";

    /// <summary>
    /// Walks every business account in pages; reports failures and Keycloak accounts no business account has. With
    /// <paramref name="importLegacyPasswords"/> (cutover only, with the owner's approval) new Keycloak accounts of active
    /// users keep their legacy password instead of receiving the set-password email.
    /// </summary>
    private static async Task<int> ReconcileAsync(IServiceProvider services, bool importLegacyPasswords, CancellationToken cancellationToken)
    {
        int checkedCount = 0, provisioned = 0, failed = 0, legacyPasswords = 0;
        Guid? after = null;
        IReadOnlyList<string> orphans = [];
        do
        {
            var report = await IdentityMaintenance.ReconcileKeycloakAsync(services, 200, after, cancellationToken, importLegacyPasswords).ConfigureAwait(false);
            checkedCount += report.Checked;
            provisioned += report.Provisioned;
            failed += report.Failed;
            legacyPasswords += report.LegacyPasswords;
            orphans = report.OrphanKeycloakUsers;
            after = report.NextAfter;
        }
        while (after is not null);
        foreach (var orphan in orphans)
        {
            Console.WriteLine($"keycloak account without a business account (left unchanged): {orphan}");
        }
        Console.WriteLine($"keycloak reconciled: {checkedCount} checked, {provisioned} provisioned or updated ({legacyPasswords} with their legacy password), {failed} failed, {orphans.Count} unlinked");
        return failed == 0 ? 0 : 1;
    }
}
