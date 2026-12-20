using System.Linq.Expressions;
using System.Text.Json.Serialization;
using Microsoft.EntityFrameworkCore;
using Npgsql;
using NpgsqlTypes;
using Vietstar.Application;
using Vietstar.Database;
using Vietstar.Database.Pipeline;
using Vietstar.Identity.Domain;
using Vietstar.Identity.Persistence;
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

/// <summary>
/// An audit record; <c>ActorName</c> is the actor's display name, null when the system acted or the user is not found.
/// <c>ResourceName</c> is what the record is about as it is named now (a user's display name, for a session its owner,
/// for an assignment or grant its receiver; a role's name) and <c>ResourceDetail</c> what an assignment or grant gave
/// (the role's name, the permission's code); both are read when the trail is listed, never stored in it.
/// </summary>
public sealed record AuditView(
    Guid Id, string Action, string ResourceType, Guid ResourceId, Guid? ActorId, Guid RequestId, Guid CorrelationId, DateTimeOffset OccurredAt,
    string? ActorName, string? ResourceName = null, string? ResourceDetail = null);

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

    public static UserView ReadUser(NpgsqlDataReader reader, int offset = 0) => new(
        reader.GetGuid(offset), reader.GetString(offset + 1), reader.GetString(offset + 2), reader.GetString(offset + 3),
        UserStatuses.Require(reader.GetString(offset + 4)), reader.GetInt64(offset + 5),
        reader.GetFieldValue<DateTimeOffset>(offset + 6), reader.GetFieldValue<DateTimeOffset>(offset + 7));

    public static Task<UserView?> LoadUserAsync(DatabaseSession session, Guid id, CancellationToken cancellationToken) =>
        session.Db<IdentityDbContext>().Set<UserRow>().AsNoTracking()
            .Where(u => u.Id == id)
            .Select(u => new UserView(
                u.Id, u.Username, u.Email, u.DisplayName, UserStatuses.Require(u.Status), u.Version, u.CreatedAt, u.UpdatedAt))
            .FirstOrDefaultAsync(cancellationToken);

    public static async Task<UserView> RequireUserAsync(DatabaseSession session, Guid id, CancellationToken cancellationToken) =>
        await LoadUserAsync(session, id, cancellationToken).ConfigureAwait(false) ?? throw new VietstarException(ErrorCode.Internal);

    public static async Task<RoleView?> LoadRoleAsync(DatabaseSession session, Guid id, CancellationToken cancellationToken)
    {
        var roles = await ReadRolesAsync(session, RoleSelect + " AND r.id = $1 GROUP BY r.id", id, cancellationToken).ConfigureAwait(false);
        return roles.Count == 0 ? null : roles[0];
    }

    public static Task<List<RoleView>> ListRolesAsync(DatabaseSession session, CancellationToken cancellationToken) =>
        ReadRolesAsync(session, RoleSelect + " GROUP BY r.id ORDER BY r.system_key IS NULL, lower(r.name), r.id LIMIT 500", null, cancellationToken);

    // SQL, not LINQ: the EF model maps system_key as a required alternate key while the column is nullable (NULL for
    // custom roles), so EF would fold "system_key IS NULL" to a constant. The model cannot change without a migration.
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

    public static async Task<AssignmentView?> LoadAssignmentAsync(DatabaseSession session, Guid id, CancellationToken cancellationToken) =>
        (await ReadAssignmentsAsync(session, a => a.Id == id, 1, cancellationToken).ConfigureAwait(false)).FirstOrDefault();

    public static Task<List<AssignmentView>> ListAssignmentsAsync(DatabaseSession session, Guid user, CancellationToken cancellationToken) =>
        ReadAssignmentsAsync(session, a => a.UserId == user, 500, cancellationToken);

    /// <summary>Live assignments with their role's name, oldest first.</summary>
    private static async Task<List<AssignmentView>> ReadAssignmentsAsync(
        DatabaseSession session, Expression<Func<RoleAssignmentRow, bool>> filter, int limit, CancellationToken cancellationToken)
    {
        var db = session.Db<IdentityDbContext>();
        var rows = await db.Set<RoleAssignmentRow>().AsNoTracking()
            .Where(filter).Where(a => a.RevokedAt == null)
            .Join(db.Set<RoleRow>(), a => a.RoleId, r => r.Id, (a, r) => new { Assignment = a, RoleName = r.Name })
            .OrderBy(x => x.Assignment.GrantedAt).ThenBy(x => x.Assignment.Id)
            .Take(limit)
            .ToListAsync(cancellationToken).ConfigureAwait(false);
        return rows.ConvertAll(x => new AssignmentView(
            x.Assignment.Id, x.Assignment.UserId, x.Assignment.RoleId, x.RoleName, ScopeOf(x.Assignment), x.Assignment.GrantedAt,
            x.Assignment.ExpiresAt));
    }

    public static async Task<GrantView?> LoadGrantAsync(DatabaseSession session, Guid id, CancellationToken cancellationToken) =>
        (await ReadGrantsAsync(session, g => g.Id == id, 1, cancellationToken).ConfigureAwait(false)).FirstOrDefault();

    public static Task<List<GrantView>> ListGrantsAsync(DatabaseSession session, Guid user, CancellationToken cancellationToken) =>
        ReadGrantsAsync(session, g => g.UserId == user, 500, cancellationToken);

    /// <summary>Live direct grants, by code (byte order), then oldest first.</summary>
    private static async Task<List<GrantView>> ReadGrantsAsync(
        DatabaseSession session, Expression<Func<PermissionGrantRow, bool>> filter, int limit, CancellationToken cancellationToken)
    {
        var rows = await session.Db<IdentityDbContext>().Set<PermissionGrantRow>().AsNoTracking()
            .Where(filter).Where(g => g.RevokedAt == null)
            .OrderBy(g => EF.Functions.Collate(g.PermissionCode, "C")).ThenBy(g => g.GrantedAt).ThenBy(g => g.Id)
            .Take(limit)
            .ToListAsync(cancellationToken).ConfigureAwait(false);
        return rows.ConvertAll(g => new GrantView(g.Id, g.UserId, g.PermissionCode, ScopeOf(g), g.GrantedAt, g.ExpiresAt));
    }

    private static AccessScope ScopeOf(ScopedGrantRow row) =>
        Scopes.FromDb(row.ScopeKind, row.ScopeType, row.ScopeId) ?? throw new VietstarException(ErrorCode.Internal);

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
