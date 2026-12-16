using Microsoft.EntityFrameworkCore;
using Vietstar.Application;
using Vietstar.Database;
using Vietstar.Database.Persistence;
using Vietstar.Database.Pipeline;
using Vietstar.Identity.Domain;
using Vietstar.Identity.Features.CompleteOidcLogin;
using Vietstar.Identity.Features.CreateRole;
using Vietstar.Identity.Persistence;
using Vietstar.Identity.Views;
using Vietstar.SharedKernel;

namespace Vietstar.Identity.Features.SyncPermissionCatalog;

public sealed record SyncReport(long Upserted, long Deprecated, long Revived);

/// <summary>
/// Makes the database catalog match the source catalog and keeps the Administrator system role holding every
/// permission (legacy <c>sync_permissions</c>). Removed codes are deprecated, never deleted; a deprecated code
/// that returns comes back without its old grants. Idempotent and safe to run concurrently.
/// </summary>
public sealed record SyncPermissionCatalog : IAppCommand<SyncReport>
{
    static string IAppCommand<SyncReport>.Name => "identity.catalog.sync";
}

internal sealed class SyncPermissionCatalogAuthorizer : IRequestAuthorizer<SyncPermissionCatalog>
{
    public ValueTask AuthorizeAsync(SyncPermissionCatalog request, OperationContext context, CancellationToken cancellationToken)
    {
        IdentityServices.RequireMaintenance(context);
        return ValueTask.CompletedTask;
    }
}

internal sealed class SyncPermissionCatalogHandler(DatabaseSession session, AuditLog audit) : Mediator.ICommandHandler<SyncPermissionCatalog, SyncReport>
{
    private const string AdministratorName = "Administrator";
    private const string AdministratorDescription = "System role holding every identity permission. Assignments are global and never expire.";

    public async ValueTask<SyncReport> Handle(SyncPermissionCatalog command, CancellationToken cancellationToken)
    {
        await ExecuteAsync("SELECT pg_advisory_xact_lock(hashtextextended('vietstar.identity.catalog', 0))", cancellationToken).ConfigureAwait(false);
        var codes = Permissions.All.Select(static p => p.Code).ToArray();
        var descriptions = Permissions.All.Select(static p => p.Description).ToArray();
        var revived = new List<string>();
        await using (var select = session.Sql("""
            SELECT code FROM identity_permissions WHERE deprecated_at IS NOT NULL AND code = ANY($1::text[]) ORDER BY code FOR UPDATE
            """).With(codes))
        await using (var reader = await select.ExecuteReaderAsync(cancellationToken).ConfigureAwait(false))
        {
            while (await reader.ReadAsync(cancellationToken).ConfigureAwait(false))
            {
                revived.Add(reader.GetString(0));
            }
        }
        if (revived.Count > 0)
        {
            var returning = revived.ToArray();
            await ExecuteAsync("""
                UPDATE identity_permission_grants SET revoked_at = GREATEST(clock_timestamp(), granted_at)
                WHERE permission_code = ANY($1::text[]) AND revoked_at IS NULL
                """, cancellationToken, (object)returning).ConfigureAwait(false);
            await ExecuteAsync("""
                WITH removed AS (DELETE FROM identity_role_permissions WHERE permission_code = ANY($1::text[]) RETURNING role_id)
                UPDATE identity_roles SET version = version + 1, updated_at = clock_timestamp()
                WHERE system_key IS NULL AND id IN (SELECT role_id FROM removed)
                """, cancellationToken, (object)returning).ConfigureAwait(false);
        }
        var upserted = await ExecuteAsync("""
            INSERT INTO identity_permissions (code, description, created_at)
            SELECT code, description, clock_timestamp() FROM unnest($1::text[], $2::text[]) AS catalog(code, description)
            ON CONFLICT (code) DO UPDATE SET description = EXCLUDED.description, deprecated_at = NULL
            WHERE identity_permissions.description IS DISTINCT FROM EXCLUDED.description OR identity_permissions.deprecated_at IS NOT NULL
            """, cancellationToken, (object)codes, (object)descriptions).ConfigureAwait(false);
        var deprecated = await session.Db<IdentityDbContext>().Set<PermissionRow>()
            .Where(p => p.DeprecatedAt == null && !codes.Contains(p.Code))
            .ExecuteUpdateAsync(set => set.SetProperty(p => p.DeprecatedAt, _ => (DateTimeOffset?)PostgresFunctions.ClockTimestamp()), cancellationToken)
            .ConfigureAwait(false);
        var role = await EnsureAdministratorRoleAsync(cancellationToken).ConfigureAwait(false);
        await RolePermissions.SetAsync(session, role, Permissions.All, cancellationToken).ConfigureAwait(false);
        if (upserted > 0 || deprecated > 0 || revived.Count > 0)
        {
            await audit.AppendAsync("identity.catalog.synchronized", "identity.role", role, null, cancellationToken).ConfigureAwait(false);
        }
        return new SyncReport(upserted, deprecated, revived.Count);
    }

    private async Task<Guid> EnsureAdministratorRoleAsync(CancellationToken cancellationToken)
    {
        try
        {
            await ExecuteAsync("""
                INSERT INTO identity_roles (id, name, description, system_key, version, created_at, updated_at)
                VALUES ($1, $2, $3, 'administrator', 1, clock_timestamp(), clock_timestamp())
                ON CONFLICT (system_key) DO NOTHING
                """, cancellationToken, UuidV7.New(), AdministratorName, AdministratorDescription).ConfigureAwait(false);
        }
        catch (Exception error) when (DatabaseErrors.IsUniqueViolation(error))
        {
            // A custom role already uses the name; it must be renamed first.
            throw new VietstarException(ErrorCode.Conflict);
        }
        return await session.Db<IdentityDbContext>().Set<RoleRow>()
            .Where(r => r.SystemKey == "administrator").Select(r => r.Id)
            .SingleAsync(cancellationToken).ConfigureAwait(false);
    }

    private async Task<int> ExecuteAsync(string sql, CancellationToken cancellationToken, params object[] parameters)
    {
        // Callers cast array arguments to object: a lone string[] would otherwise become the params array itself.
        await using var command = session.Sql(sql);
        foreach (var parameter in parameters)
        {
            command.Parameters.AddWithValue(parameter);
        }
        return await command.ExecuteNonQueryAsync(cancellationToken).ConfigureAwait(false);
    }
}
