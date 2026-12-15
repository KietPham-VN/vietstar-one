using System.Net;
using System.Text.Json;
using Microsoft.Extensions.Logging;
using Npgsql;
using Vietstar.Outbox;

namespace Vietstar.Identity.Keycloak;

/// <summary>The business-side facts the provisioner needs, read and written in the caller's transaction.</summary>
public interface IProvisioningStore
{
    Task<ProvisionedUser?> LoadAsync(Guid userId, string issuer, CancellationToken cancellationToken);

    /// <summary>
    /// Stores the (issuer, subject) link; an existing identical link (also one stored concurrently) is kept, and a
    /// different link for the user or the subject fails.
    /// </summary>
    Task LinkAsync(Guid userId, string issuer, string subject, CancellationToken cancellationToken);
}

/// <summary>A business account and its current link at <c>issuer</c> (null when not yet provisioned).</summary>
public sealed record ProvisionedUser(Guid Id, string Username, string Email, string DisplayName, string Status, string? Subject);

/// <summary>The provisioning store inside an outbox delivery (commits with the inbox receipt under the lease fence).</summary>
internal sealed class DeliveryProvisioningStore(DeliveryTransaction transaction) : IProvisioningStore
{
    public async Task<ProvisionedUser?> LoadAsync(Guid userId, string issuer, CancellationToken cancellationToken)
    {
        var rows = await transaction.QueryAsync(ProvisioningSql.Load, ProvisioningSql.Read, cancellationToken, userId, issuer).ConfigureAwait(false);
        return rows.Count == 0 ? null : rows[0];
    }

    public async Task LinkAsync(Guid userId, string issuer, string subject, CancellationToken cancellationToken)
    {
        await transaction.ExecuteAsync(ProvisioningSql.Link, cancellationToken, issuer, subject, userId).ConfigureAwait(false);
        var rows = await transaction.QueryAsync(ProvisioningSql.Verify, ProvisioningSql.ReadVerdict, cancellationToken, issuer, subject, userId)
            .ConfigureAwait(false);
        ProvisioningSql.RequireLinked(rows[0]);
    }
}

/// <summary>The provisioning store on a plain connection (operator reconciliation, one statement per call).</summary>
internal sealed class ConnectionProvisioningStore(NpgsqlDataSource dataSource) : IProvisioningStore
{
    public async Task<ProvisionedUser?> LoadAsync(Guid userId, string issuer, CancellationToken cancellationToken)
    {
        await using var command = dataSource.CreateCommand(ProvisioningSql.Load);
        command.Parameters.AddWithValue(userId);
        command.Parameters.AddWithValue(issuer);
        await using var reader = await command.ExecuteReaderAsync(cancellationToken).ConfigureAwait(false);
        return await reader.ReadAsync(cancellationToken).ConfigureAwait(false) ? ProvisioningSql.Read(reader) : null;
    }

    public async Task LinkAsync(Guid userId, string issuer, string subject, CancellationToken cancellationToken)
    {
        await using (var command = dataSource.CreateCommand(ProvisioningSql.Link))
        {
            command.Parameters.AddWithValue(issuer);
            command.Parameters.AddWithValue(subject);
            command.Parameters.AddWithValue(userId);
            await command.ExecuteNonQueryAsync(cancellationToken).ConfigureAwait(false);
        }
        await using var verify = dataSource.CreateCommand(ProvisioningSql.Verify);
        verify.Parameters.AddWithValue(issuer);
        verify.Parameters.AddWithValue(subject);
        verify.Parameters.AddWithValue(userId);
        await using var reader = await verify.ExecuteReaderAsync(cancellationToken).ConfigureAwait(false);
        await reader.ReadAsync(cancellationToken).ConfigureAwait(false);
        ProvisioningSql.RequireLinked(ProvisioningSql.ReadVerdict(reader));
    }
}

internal static class ProvisioningSql
{
    public const string Load = """
        SELECT u.id, u.username, u.email, u.display_name, u.status, e.subject
        FROM identity_users u
        LEFT JOIN identity_external_identities e ON e.user_id = u.id AND e.issuer = $2
        WHERE u.id = $1
        """;

    // Conflicts on either key, (issuer, subject) or (user_id, issuer), do nothing: two provisioners storing the same link
    // at once must not fail on whichever key PostgreSQL checks first. Verify (a separate statement, so it sees the
    // concurrent row) then requires exactly this link: a different subject for the user, or this subject for another
    // user, fails instead of silently re-linking.
    public const string Link = """
        INSERT INTO identity_external_identities (issuer, subject, user_id, linked_at) VALUES ($1, $2, $3, clock_timestamp())
        ON CONFLICT DO NOTHING
        """;

    public const string Verify = """
        SELECT count(*) FILTER (WHERE subject = $2 AND user_id = $3), count(*)
        FROM identity_external_identities
        WHERE issuer = $1 AND (subject = $2 OR user_id = $3)
        """;

    public static (long Same, long Total) ReadVerdict(System.Data.Common.DbDataReader reader) => (reader.GetInt64(0), reader.GetInt64(1));

    public static void RequireLinked((long Same, long Total) verdict)
    {
        if (verdict is not (1, 1))
        {
            throw new KeycloakException("the user or the Keycloak account is already linked differently; run reconcile-keycloak", null, retryable: false);
        }
    }

    public static ProvisionedUser Read(System.Data.Common.DbDataReader reader) => new(
        reader.GetGuid(0), reader.GetString(1), reader.GetString(2), reader.GetString(3), reader.GetString(4),
        reader.IsDBNull(5) ? null : reader.GetString(5));
}

/// <summary>
/// Mirrors business accounts into Keycloak, idempotently. Accounts are matched only through the stored link or the
/// <c>vietstar_user_id</c> attribute, never by email or username. A retried delivery after Keycloak already created
/// the user (but before the link committed) finds it by the attribute and links it.
/// </summary>
public sealed partial class KeycloakProvisioner(KeycloakAdminClient keycloak, string issuer, TimeSpan actionsLifespan, ILogger<KeycloakProvisioner> logger)
{
    public static readonly IReadOnlyList<string> NewAccountActions = ["UPDATE_PASSWORD", "VERIFY_EMAIL"];

    public string Issuer => issuer;

    public KeycloakAdminClient Client => keycloak;

    /// <summary>
    /// Creates or updates the Keycloak account of <paramref name="userId"/>; returns its Keycloak id (null if the user no
    /// longer exists). A new account normally gets the set-password email. With <paramref name="legacyPassword"/> (the
    /// cutover import of an active account's legacy hash) it is created with that password and a verified email
    /// instead, and no email is sent. Accounts that already exist in Keycloak are never given a password. With
    /// <paramref name="sendActionsEmail"/> false (an operator sets a temporary password next) no email is sent either,
    /// so break-glass works while mail is down.
    /// </summary>
    public async Task<string?> SyncAsync(
        Guid userId, IProvisioningStore store, CancellationToken cancellationToken, KeycloakCredential? legacyPassword = null, bool sendActionsEmail = true) =>
        (await SyncWithOutcomeAsync(userId, store, cancellationToken, legacyPassword, sendActionsEmail).ConfigureAwait(false)).Id;

    /// <summary><see cref="SyncAsync"/>, also telling whether the account was created with the legacy password.</summary>
    public async Task<(string? Id, bool ImportedPassword)> SyncWithOutcomeAsync(
        Guid userId, IProvisioningStore store, CancellationToken cancellationToken, KeycloakCredential? legacyPassword = null, bool sendActionsEmail = true)
    {
        ArgumentNullException.ThrowIfNull(store);
        if (await store.LoadAsync(userId, issuer, cancellationToken).ConfigureAwait(false) is not { } user)
        {
            return (null, false);
        }
        var enabled = user.Status != "disabled";
        if (user.Subject is { } subject)
        {
            var current = await keycloak.GetAsync(subject, cancellationToken).ConfigureAwait(false)
                ?? throw new KeycloakException("the linked Keycloak account no longer exists; run reconcile-keycloak", null, retryable: false);
            await UpdateIfChangedAsync(subject, current, user, enabled, cancellationToken).ConfigureAwait(false);
            return (subject, false);
        }
        var existing = await keycloak.FindByUserIdAsync(user.Id, cancellationToken).ConfigureAwait(false);
        string id;
        var importedPassword = false;
        if (existing?.Id is { } found)
        {
            id = found;
            await UpdateIfChangedAsync(id, existing, user, enabled, cancellationToken).ConfigureAwait(false);
            LogAdopted(logger, user.Id);
        }
        else
        {
            // Only an active account brings its password: a pending one never had a usable password, and a disabled
            // one keeps the reset path for when it is enabled again.
            var imported = legacyPassword is not null && user.Status == "active";
            List<string> actions = imported ? [] : [.. NewAccountActions];
            try
            {
                id = await keycloak.CreateAsync(new KeycloakUser
                {
                    Username = user.Username,
                    Email = user.Email,
                    EmailVerified = imported,
                    FirstName = user.DisplayName,
                    Enabled = enabled,
                    Attributes = new() { [KeycloakAdminClient.UserIdAttribute] = [user.Id.ToString()] },
                    RequiredActions = actions,
                    Credentials = imported ? [legacyPassword!] : null,
                }, cancellationToken).ConfigureAwait(false);
                importedPassword = imported;
                if (imported)
                {
                    LogImported(logger, user.Id);
                }
                else
                {
                    LogCreated(logger, user.Id);
                }
                existing = new KeycloakUser { Id = id, RequiredActions = actions };
            }
            catch (KeycloakException conflict) when (conflict.Status == HttpStatusCode.Conflict)
            {
                // Another provisioner (the worker, an operator command) created this account between the lookup and the
                // create: adopt it by the vietstar_user_id attribute. Anything else holding the username or email is a
                // real conflict and stays one.
                existing = await keycloak.FindByUserIdAsync(user.Id, cancellationToken).ConfigureAwait(false);
                if (existing?.Id is not { } concurrent)
                {
                    throw;
                }
                id = concurrent;
                LogAdopted(logger, user.Id);
            }
        }
        if (sendActionsEmail && enabled && existing.RequiredActions?.Contains("UPDATE_PASSWORD") == true)
        {
            await keycloak.ExecuteActionsEmailAsync(id, NewAccountActions, actionsLifespan, cancellationToken).ConfigureAwait(false);
        }
        await store.LinkAsync(user.Id, issuer, id, cancellationToken).ConfigureAwait(false);
        return (id, importedPassword);
    }

    private async Task UpdateIfChangedAsync(string id, KeycloakUser current, ProvisionedUser user, bool enabled, CancellationToken cancellationToken)
    {
        var emailChanged = !string.Equals(current.Email, user.Email, StringComparison.OrdinalIgnoreCase);
        if (!emailChanged && current.FirstName == user.DisplayName && current.Enabled == enabled)
        {
            return;
        }
        // Keycloak's PUT replaces attributes when present; send the full set we own and keep the others.
        var attributes = current.Attributes ?? [];
        attributes[KeycloakAdminClient.UserIdAttribute] = [user.Id.ToString()];
        await keycloak.UpdateAsync(id, new KeycloakUser
        {
            Email = user.Email,
            EmailVerified = emailChanged ? false : current.EmailVerified,
            FirstName = user.DisplayName,
            LastName = current.LastName,
            Enabled = enabled,
            Attributes = attributes,
        }, cancellationToken).ConfigureAwait(false);
    }

    [LoggerMessage(Level = LogLevel.Information, Message = "provisioned Keycloak account for user {UserId}")]
    private static partial void LogCreated(ILogger logger, Guid userId);

    [LoggerMessage(Level = LogLevel.Information, Message = "provisioned Keycloak account for user {UserId} with its legacy password")]
    private static partial void LogImported(ILogger logger, Guid userId);

    [LoggerMessage(Level = LogLevel.Information, Message = "linked existing Keycloak account for user {UserId}")]
    private static partial void LogAdopted(ILogger logger, Guid userId);
}

/// <summary>
/// The outbox subscriber <c>identity.keycloak-provisioner</c> for one identity event type. Keycloak failures that may
/// heal (unreachable, 5xx, 429) are retried; refusals (conflicting username or email, missing account) dead-letter.
/// </summary>
public sealed class KeycloakProvisioningConsumer(string eventType, KeycloakProvisioner provisioner) : IOutboxConsumer
{
    public const string ConsumerName = "identity.keycloak-provisioner";

    public OutboxSubscription Subscription { get; } = new(ConsumerName, eventType, 1);

    public async Task HandleAsync(ClaimedEvent claimed, DeliveryTransaction transaction, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(claimed);
        ArgumentNullException.ThrowIfNull(transaction);
        using var payload = JsonDocument.Parse(claimed.Payload);
        if (!payload.RootElement.TryGetProperty("user_id", out var userElement) || !userElement.TryGetGuid(out var userId))
        {
            throw new PermanentConsumerException("identity event without a user_id");
        }
        var store = new DeliveryProvisioningStore(transaction);
        try
        {
            switch (claimed.EventType)
            {
                case Sessions.IdentityEvents.SessionsRevoked:
                    if ((await store.LoadAsync(userId, provisioner.Issuer, cancellationToken).ConfigureAwait(false))?.Subject is { } subject)
                    {
                        await provisioner.Client.LogoutAsync(subject, cancellationToken).ConfigureAwait(false);
                    }
                    break;
                case Sessions.IdentityEvents.SessionEnded:
                    if (payload.RootElement.TryGetProperty("issuer", out var issuer) && issuer.GetString() == provisioner.Issuer
                        && payload.RootElement.TryGetProperty("idp_session_id", out var sid) && sid.GetString() is { Length: > 0 } session)
                    {
                        await provisioner.Client.DeleteSessionAsync(session, cancellationToken).ConfigureAwait(false);
                    }
                    break;
                default:
                    await provisioner.SyncAsync(userId, store, cancellationToken).ConfigureAwait(false);
                    break;
            }
        }
        catch (KeycloakException error) when (error.Retryable)
        {
            throw new RetryableConsumerException(error.Message, error);
        }
        catch (KeycloakException error)
        {
            throw new PermanentConsumerException(error.Message, error);
        }
    }
}
