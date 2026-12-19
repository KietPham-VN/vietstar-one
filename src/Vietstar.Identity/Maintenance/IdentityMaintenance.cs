using Mediator;
using Microsoft.Extensions.DependencyInjection;
using Npgsql;
using Vietstar.Application;
using Vietstar.Identity.Features.BootstrapAdministrator;
using Vietstar.Identity.Features.CleanupSessions;
using Vietstar.Identity.Features.CompleteOidcLogin;
using Vietstar.Identity.Features.RecoverAdministrator;
using Vietstar.Identity.Features.SyncPermissionCatalog;
using Vietstar.Identity.Keycloak;
using Vietstar.SharedKernel;

namespace Vietstar.Identity.Maintenance;

public sealed record ReconcileReport(int Checked, int Provisioned, int Failed, Guid? NextAfter, IReadOnlyList<string> OrphanKeycloakUsers);

/// <summary>
/// Operator procedures for the admin CLI and start-up; none is reachable over the network. Each runs as the
/// maintenance service principal through the command pipeline (transaction, audit, outbox). Passwords are never
/// arguments: a temporary credential is read from <see cref="TextReader"/> (standard input) and sent only to Keycloak.
/// </summary>
public static class IdentityMaintenance
{
    public static Task<SyncReport> SyncPermissionsAsync(IServiceProvider services, CancellationToken cancellationToken) =>
        SendAsync(services, new SyncPermissionCatalog(), cancellationToken);

    /// <summary>Active permanent global administrators (zero before the catalog was synchronized).</summary>
    public static async Task<long> ActiveAdministratorsAsync(IServiceProvider services, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(services);
        await using var command = services.GetRequiredService<NpgsqlDataSource>().CreateCommand("""
            SELECT count(DISTINCT u.id) FROM identity_users u
            JOIN identity_role_assignments a ON a.user_id = u.id
            JOIN identity_roles r ON r.id = a.role_id AND r.system_key = 'administrator'
            WHERE a.revoked_at IS NULL AND a.expires_at IS NULL AND a.scope_kind = 'global' AND u.status = 'active'
            """);
        return (long)(await command.ExecuteScalarAsync(cancellationToken).ConfigureAwait(false))!;
    }

    /// <summary>
    /// Synchronizes the catalog, then creates the first administrator. With <paramref name="temporaryPassword"/> the
    /// Keycloak account is provisioned at once and given that temporary password (changed at first login); otherwise
    /// the account receives the set-password email from provisioning.
    /// </summary>
    public static async Task<BootstrapOutcome> BootstrapAdminAsync(
        IServiceProvider services, string username, string email, string displayName, TextReader? temporaryPassword, CancellationToken cancellationToken)
    {
        await SyncPermissionsAsync(services, cancellationToken).ConfigureAwait(false);
        var outcome = await SendAsync(services, new BootstrapAdministrator(username, email, displayName), cancellationToken).ConfigureAwait(false);
        if (outcome.CreatedUserId is { } id && temporaryPassword is not null)
        {
            await SetTemporaryPasswordAsync(services, id, temporaryPassword, cancellationToken).ConfigureAwait(false);
        }
        return outcome;
    }

    public static async Task<Guid> RecoverAdminAsync(IServiceProvider services, string username, TextReader? temporaryPassword, CancellationToken cancellationToken)
    {
        await SyncPermissionsAsync(services, cancellationToken).ConfigureAwait(false);
        var id = await SendAsync(services, new RecoverAdministrator(username), cancellationToken).ConfigureAwait(false);
        if (temporaryPassword is not null)
        {
            await SetTemporaryPasswordAsync(services, id, temporaryPassword, cancellationToken).ConfigureAwait(false);
        }
        return id;
    }

    public static Task<CleanupReport> CleanupAsync(IServiceProvider services, int batch, CancellationToken cancellationToken) =>
        SendAsync(services, new CleanupSessions(batch), cancellationToken);

    /// <summary>
    /// Bounded reconciliation: provisions or updates at most <paramref name="batch"/> business accounts after
    /// <paramref name="after"/> (id order) and reports Keycloak accounts carrying a <c>vietstar_user_id</c> that no
    /// business account has. Nothing is deleted; run again with <see cref="ReconcileReport.NextAfter"/> to continue.
    /// </summary>
    public static async Task<ReconcileReport> ReconcileKeycloakAsync(
        IServiceProvider services, int batch, Guid? after, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(services);
        batch = Math.Clamp(batch, 1, 500);
        var provisioner = services.GetRequiredService<KeycloakProvisioner>();
        var dataSource = services.GetRequiredService<NpgsqlDataSource>();
        var store = new ConnectionProvisioningStore(dataSource);
        var ids = new List<Guid>();
        await using (var command = dataSource.CreateCommand(
            "SELECT id FROM identity_users WHERE ($1::uuid IS NULL OR id > $1) ORDER BY id LIMIT $2"))
        {
            command.Parameters.Add(new NpgsqlParameter { Value = (object?)after ?? DBNull.Value, NpgsqlDbType = NpgsqlTypes.NpgsqlDbType.Uuid });
            command.Parameters.AddWithValue(batch);
            await using var reader = await command.ExecuteReaderAsync(cancellationToken).ConfigureAwait(false);
            while (await reader.ReadAsync(cancellationToken).ConfigureAwait(false))
            {
                ids.Add(reader.GetGuid(0));
            }
        }
        int provisioned = 0, failed = 0;
        foreach (var id in ids)
        {
            try
            {
                if (await provisioner.SyncAsync(id, store, cancellationToken).ConfigureAwait(false) is not null)
                {
                    provisioned++;
                }
            }
            catch (KeycloakException)
            {
                failed++;
            }
        }
        var orphans = await OrphansAsync(provisioner, store, cancellationToken).ConfigureAwait(false);
        return new ReconcileReport(ids.Count, provisioned, failed, ids.Count == batch ? ids[^1] : null, orphans);
    }

    /// <summary>Keycloak accounts whose <c>vietstar_user_id</c> names no business account (the first 10 000 accounts).</summary>
    private static async Task<List<string>> OrphansAsync(
        KeycloakProvisioner provisioner, ConnectionProvisioningStore store, CancellationToken cancellationToken)
    {
        var orphans = new List<string>();
        for (var first = 0; first < 10_000; first += 100)
        {
            var page = await provisioner.Client.ListAsync(first, 100, cancellationToken).ConfigureAwait(false);
            foreach (var user in page)
            {
                if (user.Attributes?.GetValueOrDefault(KeycloakAdminClient.UserIdAttribute) is [var raw]
                    && (!Guid.TryParse(raw, out var linked) || await store.LoadAsync(linked, provisioner.Issuer, cancellationToken).ConfigureAwait(false) is null))
                {
                    orphans.Add(user.Username ?? user.Id ?? "?");
                }
            }
            if (page.Count < 100)
            {
                break;
            }
        }
        return orphans;
    }

    private static async Task SetTemporaryPasswordAsync(IServiceProvider services, Guid user, TextReader input, CancellationToken cancellationToken)
    {
        var password = await input.ReadLineAsync(cancellationToken).ConfigureAwait(false);
        if (string.IsNullOrEmpty(password))
        {
            throw new VietstarException(ErrorCode.InvalidInput, "no temporary password on standard input");
        }
        var provisioner = services.GetRequiredService<KeycloakProvisioner>();
        // No set-password email: the temporary password below replaces it, and mail may be down.
        var subject = await provisioner.SyncAsync(
                user, new ConnectionProvisioningStore(services.GetRequiredService<NpgsqlDataSource>()), cancellationToken, sendActionsEmail: false)
            .ConfigureAwait(false) ?? throw new VietstarException(ErrorCode.NotFound);
        await provisioner.Client.SetTemporaryPasswordAsync(subject, password, cancellationToken).ConfigureAwait(false);
        // Break-glass: the operator on the host vouches for the account, and recovery must work while mail is down, so
        // the only step left at Keycloak is choosing a new password (no email verification in between).
        await provisioner.Client.UpdateAsync(subject, new KeycloakUser { EmailVerified = true, RequiredActions = ["UPDATE_PASSWORD"] }, cancellationToken)
            .ConfigureAwait(false);
    }

    private static async Task<TResponse> SendAsync<TResponse>(IServiceProvider services, IAppCommand<TResponse> command, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(services);
        await using var scope = services.CreateAsyncScope();
        scope.ServiceProvider.GetRequiredService<RequestContext>().Set(IdentityServices.MaintenanceContext());
        return await scope.ServiceProvider.GetRequiredService<ISender>().Send(command, cancellationToken).ConfigureAwait(false);
    }
}
