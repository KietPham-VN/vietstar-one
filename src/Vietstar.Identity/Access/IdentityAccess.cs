using System.Data.Common;
using Microsoft.EntityFrameworkCore;
using Npgsql;
using Vietstar.Application;
using Vietstar.Database;
using Vietstar.Database.Persistence;
using Vietstar.Identity.Domain;
using Vietstar.Identity.Persistence;
using Vietstar.SharedKernel;

namespace Vietstar.Identity.Access;

/// <summary>A signed-in user acting through one live session.</summary>
public readonly record struct Principal(Guid UserId, Guid SessionId)
{
    /// <summary>Service actors are refused (PERMISSION_DENIED); anonymous or session-less callers are unauthenticated.</summary>
    public static Principal FromContext(OperationContext context)
    {
        ArgumentNullException.ThrowIfNull(context);
        return (context.Actor, context.SessionId) switch
        {
            (Actor.PrincipalActor principal, { } session) => new Principal(principal.Id.Value, session.Value),
            (Actor.ServiceActor, _) => throw new VietstarException(ErrorCode.PermissionDenied),
            _ => throw new VietstarException(ErrorCode.Unauthenticated),
        };
    }
}

/// <summary>
/// Default-deny policy evaluation inside the pipeline transaction (legacy <c>policy.rs</c> and the admin helpers).
/// A request is authorized only when its principal is a live session of an active user and at least one live
/// grant of the required permission has a scope covering the resource. Each grant keeps its own scope.
/// Commands lock what they rely on (<c>FOR SHARE</c>) until commit.
/// </summary>
public sealed class IdentityAccess(DatabaseSession session)
{
    private const string PrincipalSql = """
        SELECT u.id FROM identity_users u
        JOIN identity_sessions s ON s.user_id = u.id
        WHERE u.id = $1 AND s.id = $2 AND u.status = 'active' AND s.revoked_at IS NULL
          AND s.idle_expires_at > statement_timestamp()
          AND s.absolute_expires_at > statement_timestamp()
        """;

    private const string RoleScopesSql = """
        SELECT a.scope_kind, a.scope_type, a.scope_id
        FROM identity_role_assignments a
        JOIN identity_role_permissions rp ON rp.role_id = a.role_id
        JOIN identity_roles r ON r.id = a.role_id
        JOIN identity_permissions p ON p.code = rp.permission_code
        WHERE a.user_id = $1 AND rp.permission_code = $2 AND a.revoked_at IS NULL
          AND (a.expires_at IS NULL OR a.expires_at > statement_timestamp())
          AND r.deleted_at IS NULL AND p.deprecated_at IS NULL
        """;

    private const string DirectScopesSql = """
        SELECT g.scope_kind, g.scope_type, g.scope_id
        FROM identity_permission_grants g
        JOIN identity_permissions p ON p.code = g.permission_code
        WHERE g.user_id = $1 AND g.permission_code = $2 AND g.revoked_at IS NULL
          AND (g.expires_at IS NULL OR g.expires_at > statement_timestamp())
          AND p.deprecated_at IS NULL
        """;

    private static readonly string[] GrantLockSql =
    [
        "SELECT 1 FROM identity_role_assignments WHERE user_id = $1 AND revoked_at IS NULL FOR SHARE",
        """
        SELECT 1 FROM identity_role_permissions
        WHERE role_id IN (SELECT role_id FROM identity_role_assignments WHERE user_id = $1 AND revoked_at IS NULL)
        FOR SHARE
        """,
        "SELECT 1 FROM identity_permission_grants WHERE user_id = $1 AND revoked_at IS NULL FOR SHARE",
    ];

    private const string EffectiveGrantsSql = """
        SELECT rp.permission_code, a.scope_kind, a.scope_type, a.scope_id, true, r.id, r.name, a.expires_at
        FROM identity_role_assignments a
        JOIN identity_roles r ON r.id = a.role_id AND r.deleted_at IS NULL
        JOIN identity_role_permissions rp ON rp.role_id = a.role_id
        JOIN identity_permissions p ON p.code = rp.permission_code AND p.deprecated_at IS NULL
        WHERE a.user_id = $1 AND a.revoked_at IS NULL
          AND (a.expires_at IS NULL OR a.expires_at > statement_timestamp())
        UNION ALL
        SELECT g.permission_code, g.scope_kind, g.scope_type, g.scope_id, false, g.id, NULL, g.expires_at
        FROM identity_permission_grants g
        JOIN identity_permissions p ON p.code = g.permission_code AND p.deprecated_at IS NULL
        WHERE g.user_id = $1 AND g.revoked_at IS NULL
          AND (g.expires_at IS NULL OR g.expires_at > statement_timestamp())
        ORDER BY 1, 2, 6
        """;

    public DatabaseSession Session => session;

    public async Task VerifyPrincipalAsync(Principal principal, GrantLock grantLock, CancellationToken cancellationToken)
    {
        await using var command = session.Sql(PrincipalStatement(grantLock));
        command.Parameters.AddWithValue(principal.UserId);
        command.Parameters.AddWithValue(principal.SessionId);
        if (await command.ExecuteScalarAsync(cancellationToken).ConfigureAwait(false) is null)
        {
            throw new VietstarException(ErrorCode.Unauthenticated);
        }
    }

    /// <summary>
    /// Verifies the principal, then each permission in order, locking each one's grants. The statements travel in
    /// one round trip and are judged in order: the first that fails decides the error.
    /// </summary>
    public Task<Principal> RequireAllAsync(
        OperationContext context, IReadOnlyList<PermissionEntry> permissions, ResourceScopes resource, GrantLock grantLock, CancellationToken cancellationToken) =>
        AuthorizeAsync(context, permissions, grantLock, scopes => scopes.Any(resource.IsCoveredBy), cancellationToken);

    public Task<Principal> RequireAsync(OperationContext context, PermissionEntry permission, GrantLock grantLock, CancellationToken cancellationToken) =>
        RequireAllAsync(context, [permission], ResourceScopes.GlobalOnly, grantLock, cancellationToken);

    /// <summary>For list and detail queries over scoped resources; an empty result denies.</summary>
    public async Task<(Principal Principal, AllowedScopes Allowed)> AllowedScopesAsync(
        OperationContext context, PermissionEntry permission, CancellationToken cancellationToken)
    {
        List<AccessScope> granted = [];
        var principal = await AuthorizeAsync(
            context,
            [permission],
            GrantLock.None,
            scopes =>
            {
                granted = scopes;
                return true;
            },
            cancellationToken).ConfigureAwait(false);
        var allowed = AllowedScopes.From(granted);
        return allowed.IsEmpty ? throw new VietstarException(ErrorCode.PermissionDenied) : (principal, allowed);
    }

    /// <summary>Verifies the caller's own session (queries and commands that concern only the caller).</summary>
    public async Task<Principal> RequireSelfAsync(OperationContext context, GrantLock grantLock, CancellationToken cancellationToken)
    {
        var principal = Principal.FromContext(context);
        await VerifyPrincipalAsync(principal, grantLock, cancellationToken).ConfigureAwait(false);
        return principal;
    }

    /// <summary>
    /// One batch: the principal check, then the role and direct grants of each permission. The SQL, its order and
    /// its locks are those of separate statements; only the round trips are shared. A caller that fails an early
    /// check has still run the later statements, whose locks end with the transaction it is refused in.
    /// </summary>
    private async Task<Principal> AuthorizeAsync(
        OperationContext context, IReadOnlyList<PermissionEntry> permissions, GrantLock grantLock, Func<List<AccessScope>, bool> holds,
        CancellationToken cancellationToken)
    {
        var principal = Principal.FromContext(context);
        var statements = new List<string>(1 + (2 * permissions.Count)) { PrincipalStatement(grantLock) };
        foreach (var _ in permissions)
        {
            statements.Add(grantLock == GrantLock.Shared ? RoleScopesSql + " FOR SHARE OF a, rp" : RoleScopesSql);
            statements.Add(grantLock == GrantLock.Shared ? DirectScopesSql + " FOR SHARE OF g" : DirectScopesSql);
        }
        await using var batch = session.Batch(statements);
        batch.BatchCommands[0].Parameters.AddWithValue(principal.UserId);
        batch.BatchCommands[0].Parameters.AddWithValue(principal.SessionId);
        for (var i = 1; i < batch.BatchCommands.Count; i++)
        {
            batch.BatchCommands[i].Parameters.AddWithValue(principal.UserId);
            batch.BatchCommands[i].Parameters.AddWithValue(permissions[(i - 1) / 2].Code);
        }
        await using var reader = await batch.ExecuteReaderAsync(cancellationToken).ConfigureAwait(false);
        if (!await reader.ReadAsync(cancellationToken).ConfigureAwait(false))
        {
            throw await RefusalAsync(reader, ErrorCode.Unauthenticated).ConfigureAwait(false);
        }
        for (var i = 0; i < permissions.Count; i++)
        {
            var scopes = new List<AccessScope>();
            await NextScopesAsync(reader, scopes, cancellationToken).ConfigureAwait(false);
            await NextScopesAsync(reader, scopes, cancellationToken).ConfigureAwait(false);
            if (!holds(scopes))
            {
                throw await RefusalAsync(reader, ErrorCode.PermissionDenied).ConfigureAwait(false);
            }
        }
        return principal;
    }

    private static string PrincipalStatement(GrantLock grantLock) =>
        grantLock == GrantLock.Shared ? PrincipalSql + " FOR SHARE OF u, s" : PrincipalSql;

    private static async Task NextScopesAsync(NpgsqlDataReader reader, List<AccessScope> scopes, CancellationToken cancellationToken)
    {
        await reader.NextResultAsync(cancellationToken).ConfigureAwait(false);
        while (await reader.ReadAsync(cancellationToken).ConfigureAwait(false))
        {
            if (Scopes.FromDb(reader.GetString(0), NullableString(reader, 1), NullableGuid(reader, 2)) is { } scope)
            {
                scopes.Add(scope);
            }
        }
    }

    /// <summary>
    /// Live grants of known, non-deprecated permissions; unknown codes are dropped. With <see cref="GrantLock.Shared"/>
    /// the user's assignments, their roles' permission rows and direct grants are locked until commit.
    /// </summary>
    public Task<IReadOnlyList<EffectiveGrant>> EffectiveGrantsAsync(Guid userId, GrantLock grantLock, CancellationToken cancellationToken) =>
        GrantsAsync(null, userId, grantLock, cancellationToken);

    /// <summary>Verifies the caller's session and locks and returns all of its grants (legacy <c>actor</c>).</summary>
    public async Task<(Principal Principal, IReadOnlyList<EffectiveGrant> Grants)> ActorAsync(OperationContext context, CancellationToken cancellationToken)
    {
        var principal = Principal.FromContext(context);
        return (principal, await GrantsAsync(principal, principal.UserId, GrantLock.Shared, cancellationToken).ConfigureAwait(false));
    }

    /// <summary>One batch, in this order: the principal check if asked for, the three locks if asked for, the grants.</summary>
    private async Task<IReadOnlyList<EffectiveGrant>> GrantsAsync(Principal? verify, Guid userId, GrantLock grantLock, CancellationToken cancellationToken)
    {
        var statements = new List<string>(5);
        if (verify is not null)
        {
            statements.Add(PrincipalStatement(grantLock));
        }
        if (grantLock == GrantLock.Shared)
        {
            statements.AddRange(GrantLockSql);
        }
        statements.Add(EffectiveGrantsSql);
        await using var batch = session.Batch(statements);
        for (var i = 0; i < batch.BatchCommands.Count; i++)
        {
            batch.BatchCommands[i].Parameters.AddWithValue(userId);
        }
        if (verify is { } principal)
        {
            batch.BatchCommands[0].Parameters.AddWithValue(principal.SessionId);
        }
        await using var reader = await batch.ExecuteReaderAsync(cancellationToken).ConfigureAwait(false);
        if (verify is not null && !await reader.ReadAsync(cancellationToken).ConfigureAwait(false))
        {
            throw await RefusalAsync(reader, ErrorCode.Unauthenticated).ConfigureAwait(false);
        }
        for (var i = 1; i < statements.Count; i++)
        {
            await reader.NextResultAsync(cancellationToken).ConfigureAwait(false);
        }
        var grants = new List<EffectiveGrant>();
        while (await reader.ReadAsync(cancellationToken).ConfigureAwait(false))
        {
            if (Permissions.Parse(reader.GetString(0)) is not { } permission
                || Scopes.FromDb(reader.GetString(1), NullableString(reader, 2), NullableGuid(reader, 3)) is not { } scope)
            {
                continue;
            }
            GrantSource source = reader.GetBoolean(4)
                ? new GrantSource.Role(reader.GetGuid(5), NullableString(reader, 6) ?? string.Empty)
                : new GrantSource.Direct(reader.GetGuid(5));
            grants.Add(new EffectiveGrant(permission, scope, source, NullableTime(reader, 7)));
        }
        return grants;
    }

    /// <summary>
    /// The refusal of a batch whose later statements have not been read. Closing the reader reads them, and one of
    /// them may fail on its own (a lock timeout on a grant row): the caller was refused before that statement
    /// mattered, as when the statements were sent one by one, so the refusal is what is reported.
    /// </summary>
    private static async Task<VietstarException> RefusalAsync(DbDataReader reader, ErrorCode code)
    {
        try
        {
            await reader.DisposeAsync().ConfigureAwait(false);
        }
        catch (DbException)
        {
            // The transaction ends with the refusal either way.
        }
        return new VietstarException(code);
    }

    public static void Require(IReadOnlyList<EffectiveGrant> grants, PermissionEntry permission, AccessScope scope)
    {
        if (!Delegation.Holds(grants, permission, scope))
        {
            throw new VietstarException(ErrorCode.PermissionDenied);
        }
    }

    /// <summary>Conferring a permission requires holding it at a covering scope for at least as long.</summary>
    public static void RequireDelegable(IReadOnlyList<EffectiveGrant> grants, PermissionEntry permission, AccessScope scope, DateTimeOffset? until)
    {
        if (!Delegation.MayDelegate(grants, permission, scope, until))
        {
            throw new VietstarException(ErrorCode.PermissionDenied);
        }
    }

    /// <summary>Nobody confers access on themselves, even within their own authority.</summary>
    public static void RequireOther(Principal actor, Guid user)
    {
        if (actor.UserId == user)
        {
            throw new VietstarException(ErrorCode.PermissionDenied);
        }
    }

    /// <summary>Lets a scoped holder see that the permission exists before the scope check.</summary>
    public static void RequireAnyScope(IReadOnlyList<EffectiveGrant> grants, PermissionEntry permission)
    {
        if (!grants.Any(grant => grant.Permission == permission))
        {
            throw new VietstarException(ErrorCode.PermissionDenied);
        }
    }

    public async Task RequireUserExistsAsync(Guid user, CancellationToken cancellationToken)
    {
        if (!UuidV7.IsValid(user)
            || !await session.Db<IdentityDbContext>().Set<UserRow>().AnyAsync(u => u.Id == user, cancellationToken).ConfigureAwait(false))
        {
            throw new VietstarException(ErrorCode.NotFound);
        }
    }

    /// <summary>Locks the live roles assigned to <paramref name="user"/> (FOR SHARE, in id order).</summary>
    public async Task LockRolesOfAsync(Guid user, CancellationToken cancellationToken)
    {
        await using var command = session.Sql("""
            SELECT 1 FROM identity_roles
            WHERE deleted_at IS NULL AND id IN (
                SELECT role_id FROM identity_role_assignments WHERE user_id = $1 AND revoked_at IS NULL
            )
            ORDER BY id FOR SHARE
            """);
        command.Parameters.AddWithValue(user);
        await command.ExecuteNonQueryAsync(cancellationToken).ConfigureAwait(false);
    }

    /// <summary>Administering another account requires holding everything it holds.</summary>
    public async Task RequireDominatesAsync(Principal actor, IReadOnlyList<EffectiveGrant> actorGrants, Guid target, CancellationToken cancellationToken)
    {
        await RequireUserExistsAsync(target, cancellationToken).ConfigureAwait(false);
        if (target == actor.UserId)
        {
            return;
        }
        // Roles before the row (the lock order of the administrator-removing commands), the row blocks new
        // grants to the target, and the roles again under the row lock cover any role assigned in between.
        await LockRolesOfAsync(target, cancellationToken).ConfigureAwait(false);
        await using (var command = session.Sql("SELECT 1 FROM identity_users WHERE id = $1 FOR UPDATE"))
        {
            command.Parameters.AddWithValue(target);
            await command.ExecuteNonQueryAsync(cancellationToken).ConfigureAwait(false);
        }
        await LockRolesOfAsync(target, cancellationToken).ConfigureAwait(false);
        var targetGrants = await EffectiveGrantsAsync(target, GrantLock.None, cancellationToken).ConfigureAwait(false);
        if (!Delegation.Dominates(actorGrants, targetGrants))
        {
            throw new VietstarException(ErrorCode.PermissionDenied);
        }
    }

    /// <summary>
    /// Removing access follows the rules for conferring it: from another user the actor must be able to delegate
    /// each removed permission for as long as it was held and must dominate the holder; giving up one's own
    /// access needs only that the actor holds it at that scope.
    /// </summary>
    public async Task RequireMayRemoveAsync(
        Principal actor, IReadOnlyList<EffectiveGrant> grants, Guid holder, IReadOnlyList<PermissionEntry> permissions,
        AccessScope scope, DateTimeOffset? heldUntil, CancellationToken cancellationToken)
    {
        if (actor.UserId == holder)
        {
            foreach (var permission in permissions)
            {
                Require(grants, permission, scope);
            }
            return;
        }
        foreach (var permission in permissions)
        {
            RequireDelegable(grants, permission, scope, heldUntil);
        }
        await RequireDominatesAsync(actor, grants, holder, cancellationToken).ConfigureAwait(false);
    }

    /// <summary>Serializes every change that could remove the last administrator. Take it before other identity row locks.</summary>
    public async Task<Guid> LockAdministratorRoleAsync(CancellationToken cancellationToken)
    {
        await using var command = session.Sql("SELECT id FROM identity_roles WHERE system_key = 'administrator' FOR UPDATE");
        return await command.ExecuteScalarAsync(cancellationToken).ConfigureAwait(false) is Guid id
            ? id
            : throw new VietstarException(ErrorCode.FailedPrecondition);
    }

    /// <summary>Same lock order as the administrator-removing commands, without excluding them.</summary>
    public async Task ShareAdministratorRoleAsync(CancellationToken cancellationToken)
    {
        await using var command = session.Sql("SELECT 1 FROM identity_roles WHERE system_key = 'administrator' FOR SHARE");
        await command.ExecuteNonQueryAsync(cancellationToken).ConfigureAwait(false);
    }

    /// <summary>Call after applying a change, under <see cref="LockAdministratorRoleAsync"/>.</summary>
    public async Task EnsureAdministratorRemainsAsync(Guid administratorRole, CancellationToken cancellationToken)
    {
        if (await CountAdministratorsAsync(session, administratorRole, cancellationToken).ConfigureAwait(false) == 0)
        {
            throw new VietstarException(ErrorCode.FailedPrecondition);
        }
    }

    /// <summary>Active users holding a live, permanent, global assignment of the administrator role.</summary>
    public static Task<long> CountAdministratorsAsync(DatabaseSession session, Guid administratorRole, CancellationToken cancellationToken)
    {
        var db = session.Db<IdentityDbContext>();
        return db.Set<UserRow>().LongCountAsync(
            u => u.Status == "active" && db.Set<RoleAssignmentRow>().Any(a =>
                a.UserId == u.Id && a.RoleId == administratorRole && a.RevokedAt == null && a.ExpiresAt == null && a.ScopeKind == "global"),
            cancellationToken);
    }

    /// <summary>Clears expired assignments and grants out of the live uniqueness keys, so access can be conferred again.</summary>
    public async Task RetireExpiredAsync(Guid user, CancellationToken cancellationToken)
    {
        var db = session.Db<IdentityDbContext>();
        await db.Set<RoleAssignmentRow>()
            .Where(a => a.UserId == user && a.RevokedAt == null && a.ExpiresAt <= PostgresFunctions.ClockTimestamp())
            .ExecuteUpdateAsync(set => set.SetProperty(a => a.RevokedAt, a => a.ExpiresAt), cancellationToken).ConfigureAwait(false);
        await db.Set<PermissionGrantRow>()
            .Where(g => g.UserId == user && g.RevokedAt == null && g.ExpiresAt <= PostgresFunctions.ClockTimestamp())
            .ExecuteUpdateAsync(set => set.SetProperty(g => g.RevokedAt, g => g.ExpiresAt), cancellationToken).ConfigureAwait(false);
    }

    internal static string? NullableString(NpgsqlDataReader reader, int ordinal) => reader.IsDBNull(ordinal) ? null : reader.GetString(ordinal);

    internal static Guid? NullableGuid(NpgsqlDataReader reader, int ordinal) => reader.IsDBNull(ordinal) ? null : reader.GetGuid(ordinal);

    internal static DateTimeOffset? NullableTime(NpgsqlDataReader reader, int ordinal) =>
        reader.IsDBNull(ordinal) ? null : reader.GetFieldValue<DateTimeOffset>(ordinal);
}
