using System.Text.Json.Serialization;
using Npgsql;
using NpgsqlTypes;
using Vietstar.Application;
using Vietstar.Database;
using Vietstar.Database.Pipeline;
using Vietstar.Identity.Access;
using Vietstar.Identity.Domain;
using Vietstar.SharedKernel;

namespace Vietstar.Identity.Views;

/// <summary>
/// A user account as returned by the API and stored in idempotency receipts (snake_case JSON, timestamps in
/// chrono's RFC 3339 form, so receipts written by either implementation replay in the other).
/// </summary>
public sealed record UserView(
    Guid Id, string Username, string Email, string DisplayName, UserStatus Status, long Version,
    [property: JsonConverter(typeof(Rfc3339Converter))] DateTimeOffset CreatedAt,
    [property: JsonConverter(typeof(Rfc3339Converter))] DateTimeOffset UpdatedAt);

/// <summary>A role; <see cref="PermissionCodes"/> are sorted by code. Stored in receipts.</summary>
public sealed record RoleView(Guid Id, string Name, string Description, bool System, long Version, IReadOnlyList<string> PermissionCodes);

public sealed record AssignmentView(
    Guid Id, Guid UserId, Guid RoleId, string RoleName, AccessScope Scope, DateTimeOffset GrantedAt, DateTimeOffset? ExpiresAt);

public sealed record GrantView(Guid Id, Guid UserId, string Code, AccessScope Scope, DateTimeOffset GrantedAt, DateTimeOffset? ExpiresAt);

public sealed record AuditView(
    Guid Id, string Action, string ResourceType, Guid ResourceId, Guid? ActorId, Guid RequestId, Guid CorrelationId, DateTimeOffset OccurredAt);

public sealed record SessionView(
    Guid Id, string Kind, DateTimeOffset CreatedAt, DateTimeOffset LastSeenAt, DateTimeOffset IdleExpiresAt, DateTimeOffset AbsoluteExpiresAt, string UserAgent);

/// <summary>Row loaders shared by the identity slices; every statement runs in the pipeline transaction.</summary>
internal static class IdentityViews
{
    public const string UserColumns = "id, username, email, display_name, status, version, created_at, updated_at";

    private const string RoleSelect = """
        SELECT r.id, r.name, r.description, r.system_key IS NOT NULL AS system, r.version,
               COALESCE(array_agg(rp.permission_code ORDER BY rp.permission_code COLLATE "C")
                        FILTER (WHERE rp.permission_code IS NOT NULL), '{}') AS permission_codes
        FROM identity_roles r
        LEFT JOIN identity_role_permissions rp ON rp.role_id = r.id
        WHERE r.deleted_at IS NULL
        """;

    private const string AssignmentSelect = """
        SELECT a.id, a.user_id, a.role_id, r.name, a.scope_kind, a.scope_type, a.scope_id, a.granted_at, a.expires_at
        FROM identity_role_assignments a
        JOIN identity_roles r ON r.id = a.role_id
        WHERE a.revoked_at IS NULL
        """;

    private const string GrantSelect = """
        SELECT id, user_id, permission_code, scope_kind, scope_type, scope_id, granted_at, expires_at
        FROM identity_permission_grants
        WHERE revoked_at IS NULL
        """;

    public static UserView ReadUser(NpgsqlDataReader reader, int offset = 0) => new(
        reader.GetGuid(offset), reader.GetString(offset + 1), reader.GetString(offset + 2), reader.GetString(offset + 3),
        UserStatuses.Require(reader.GetString(offset + 4)), reader.GetInt64(offset + 5),
        reader.GetFieldValue<DateTimeOffset>(offset + 6), reader.GetFieldValue<DateTimeOffset>(offset + 7));

    public static async Task<UserView?> LoadUserAsync(DatabaseSession session, Guid id, CancellationToken cancellationToken)
    {
        await using var command = session.Sql($"SELECT {UserColumns} FROM identity_users WHERE id = $1");
        command.Parameters.AddWithValue(id);
        await using var reader = await command.ExecuteReaderAsync(cancellationToken).ConfigureAwait(false);
        return await reader.ReadAsync(cancellationToken).ConfigureAwait(false) ? ReadUser(reader) : null;
    }

    public static async Task<UserView> RequireUserAsync(DatabaseSession session, Guid id, CancellationToken cancellationToken) =>
        await LoadUserAsync(session, id, cancellationToken).ConfigureAwait(false) ?? throw new VietstarException(ErrorCode.Internal);

    public static async Task<RoleView?> LoadRoleAsync(DatabaseSession session, Guid id, CancellationToken cancellationToken)
    {
        var roles = await ReadRolesAsync(session, RoleSelect + " AND r.id = $1 GROUP BY r.id", id, cancellationToken).ConfigureAwait(false);
        return roles.Count == 0 ? null : roles[0];
    }

    public static Task<List<RoleView>> ListRolesAsync(DatabaseSession session, CancellationToken cancellationToken) =>
        ReadRolesAsync(session, RoleSelect + " GROUP BY r.id ORDER BY r.system_key IS NULL, lower(r.name), r.id LIMIT 500", null, cancellationToken);

    private static async Task<List<RoleView>> ReadRolesAsync(DatabaseSession session, string sql, Guid? id, CancellationToken cancellationToken)
    {
        await using var command = session.Sql(sql);
        if (id is { } value)
        {
            command.Parameters.AddWithValue(value);
        }
        var roles = new List<RoleView>();
        await using var reader = await command.ExecuteReaderAsync(cancellationToken).ConfigureAwait(false);
        while (await reader.ReadAsync(cancellationToken).ConfigureAwait(false))
        {
            roles.Add(new RoleView(
                reader.GetGuid(0), reader.GetString(1), reader.GetString(2), reader.GetBoolean(3), reader.GetInt64(4),
                reader.GetFieldValue<string[]>(5)));
        }
        return roles;
    }

    /// <summary>Catalog permissions of a role; unknown codes are ignored.</summary>
    public static IReadOnlyList<PermissionEntry> CodesOf(RoleView role) =>
        role.PermissionCodes.Select(Permissions.Parse).OfType<PermissionEntry>().ToList();

    public static async Task<AssignmentView?> LoadAssignmentAsync(DatabaseSession session, Guid id, CancellationToken cancellationToken)
    {
        var rows = await ReadAssignmentsAsync(session, AssignmentSelect + " AND a.id = $1", id, cancellationToken).ConfigureAwait(false);
        return rows.Count == 0 ? null : rows[0];
    }

    public static Task<List<AssignmentView>> ListAssignmentsAsync(DatabaseSession session, Guid user, CancellationToken cancellationToken) =>
        ReadAssignmentsAsync(session, AssignmentSelect + " AND a.user_id = $1 ORDER BY a.granted_at, a.id LIMIT 500", user, cancellationToken);

    private static async Task<List<AssignmentView>> ReadAssignmentsAsync(DatabaseSession session, string sql, Guid id, CancellationToken cancellationToken)
    {
        await using var command = session.Sql(sql);
        command.Parameters.AddWithValue(id);
        var rows = new List<AssignmentView>();
        await using var reader = await command.ExecuteReaderAsync(cancellationToken).ConfigureAwait(false);
        while (await reader.ReadAsync(cancellationToken).ConfigureAwait(false))
        {
            rows.Add(new AssignmentView(
                reader.GetGuid(0), reader.GetGuid(1), reader.GetGuid(2), reader.GetString(3),
                ScopeAt(reader, 4), reader.GetFieldValue<DateTimeOffset>(7), IdentityAccess.NullableTime(reader, 8)));
        }
        return rows;
    }

    public static async Task<GrantView?> LoadGrantAsync(DatabaseSession session, Guid id, CancellationToken cancellationToken)
    {
        var rows = await ReadGrantsAsync(session, GrantSelect + " AND id = $1", id, cancellationToken).ConfigureAwait(false);
        return rows.Count == 0 ? null : rows[0];
    }

    public static Task<List<GrantView>> ListGrantsAsync(DatabaseSession session, Guid user, CancellationToken cancellationToken) =>
        ReadGrantsAsync(session, GrantSelect + " AND user_id = $1 ORDER BY permission_code COLLATE \"C\", granted_at, id LIMIT 500", user, cancellationToken);

    private static async Task<List<GrantView>> ReadGrantsAsync(DatabaseSession session, string sql, Guid id, CancellationToken cancellationToken)
    {
        await using var command = session.Sql(sql);
        command.Parameters.AddWithValue(id);
        var rows = new List<GrantView>();
        await using var reader = await command.ExecuteReaderAsync(cancellationToken).ConfigureAwait(false);
        while (await reader.ReadAsync(cancellationToken).ConfigureAwait(false))
        {
            rows.Add(new GrantView(
                reader.GetGuid(0), reader.GetGuid(1), reader.GetString(2), ScopeAt(reader, 3),
                reader.GetFieldValue<DateTimeOffset>(6), IdentityAccess.NullableTime(reader, 7)));
        }
        return rows;
    }

    private static AccessScope ScopeAt(NpgsqlDataReader reader, int offset) =>
        Scopes.FromDb(reader.GetString(offset), IdentityAccess.NullableString(reader, offset + 1), IdentityAccess.NullableGuid(reader, offset + 2))
        ?? throw new VietstarException(ErrorCode.Internal);

    /// <summary>Adds a positional parameter with an explicit type, so null values bind correctly.</summary>
    public static NpgsqlCommand With(this NpgsqlCommand command, object? value, NpgsqlDbType type)
    {
        command.Parameters.Add(new NpgsqlParameter { Value = value ?? DBNull.Value, NpgsqlDbType = type });
        return command;
    }

    /// <summary>Adds a positional parameter (non-null values).</summary>
    public static NpgsqlCommand With<T>(this NpgsqlCommand command, T value) where T : notnull
    {
        command.Parameters.AddWithValue(value);
        return command;
    }
}
