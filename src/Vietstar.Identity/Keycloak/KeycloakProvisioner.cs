using System.Text.Json;
using Microsoft.Extensions.Logging;
using Npgsql;
using Vietstar.Outbox;

namespace Vietstar.Identity.Keycloak;

/// <summary>The business-side facts the provisioner needs, read and written in the caller's transaction.</summary>
public interface IProvisioningStore
{
    Task<ProvisionedUser?> LoadAsync(Guid userId, string issuer, CancellationToken cancellationToken);

    /// <summary>Stores the (issuer, subject) link; an existing identical link is kept.</summary>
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

    public Task LinkAsync(Guid userId, string issuer, string subject, CancellationToken cancellationToken) =>
        transaction.ExecuteAsync(ProvisioningSql.Link, cancellationToken, issuer, subject, userId);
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
        await using var command = dataSource.CreateCommand(ProvisioningSql.Link);
        command.Parameters.AddWithValue(issuer);
        command.Parameters.AddWithValue(subject);
        command.Parameters.AddWithValue(userId);
        await command.ExecuteNonQueryAsync(cancellationToken).ConfigureAwait(false);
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

    // A different subject already linked for this user (or this subject for another user) violates a key and
    // fails the delivery instead of silently re-linking.
    public const string Link = """
        INSERT INTO identity_external_identities (issuer, subject, user_id, linked_at) VALUES ($1, $2, $3, clock_timestamp())
        ON CONFLICT (issuer, subject) DO NOTHING
        """;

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

    /// <summary>Creates or updates the Keycloak account of <paramref name="userId"/>; returns its Keycloak id (null if the user no longer exists).</summary>
    public async Task<string?> SyncAsync(Guid userId, IProvisioningStore store, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(store);
        if (await store.LoadAsync(userId, issuer, cancellationToken).ConfigureAwait(false) is not { } user)
        {
            return null;
        }
        var enabled = user.Status != "disabled";
        if (user.Subject is { } subject)
        {
            var current = await keycloak.GetAsync(subject, cancellationToken).ConfigureAwait(false)
                ?? throw new KeycloakException("the linked Keycloak account no longer exists; run reconcile-keycloak", null, retryable: false);
            await UpdateIfChangedAsync(subject, current, user, enabled, cancellationToken).ConfigureAwait(false);
            return subject;
        }
        var existing = await keycloak.FindByUserIdAsync(user.Id, cancellationToken).ConfigureAwait(false);
        string id;
        if (existing?.Id is { } found)
        {
            id = found;
            await UpdateIfChangedAsync(id, existing, user, enabled, cancellationToken).ConfigureAwait(false);
            LogAdopted(logger, user.Id);
        }
        else
        {
            id = await keycloak.CreateAsync(new KeycloakUser
            {
                Username = user.Username,
                Email = user.Email,
                EmailVerified = false,
                FirstName = user.DisplayName,
                Enabled = enabled,
                Attributes = new() { [KeycloakAdminClient.UserIdAttribute] = [user.Id.ToString()] },
                RequiredActions = [.. NewAccountActions],
            }, cancellationToken).ConfigureAwait(false);
            LogCreated(logger, user.Id);
            existing = new KeycloakUser { Id = id, RequiredActions = [.. NewAccountActions] };
        }
        if (enabled && existing.RequiredActions?.Contains("UPDATE_PASSWORD") == true)
        {
            await keycloak.ExecuteActionsEmailAsync(id, NewAccountActions, actionsLifespan, cancellationToken).ConfigureAwait(false);
        }
        await store.LinkAsync(user.Id, issuer, id, cancellationToken).ConfigureAwait(false);
        return id;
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
