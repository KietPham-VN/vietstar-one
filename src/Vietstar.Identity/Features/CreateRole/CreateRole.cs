using FluentValidation;
using Microsoft.EntityFrameworkCore;
using Vietstar.Application;
using Vietstar.Database;
using Vietstar.Database.Pipeline;
using Vietstar.Identity.Access;
using Vietstar.Identity.Domain;
using Vietstar.Identity.Persistence;
using Vietstar.Identity.Views;
using Vietstar.SharedKernel;

namespace Vietstar.Identity.Features.CreateRole;

/// <summary>Creates a custom role. The creator must be able to delegate every permission it contains, permanently and globally.</summary>
public sealed record CreateRole(string Name, string Description, IReadOnlyList<string> PermissionCodes, string? IdempotencyKey = null)
    : IAppCommand<RoleView>, IIdempotentCommand
{
    static string IAppCommand<RoleView>.Name => "identity.role.create";

    string? IIdempotentCommand.IdempotencyKey => string.IsNullOrEmpty(IdempotencyKey) ? null : IdempotencyKey;

    /// <summary>Legacy <c>(name, description, [codes in catalog order])</c>.</summary>
    public byte[] CanonicalRequest()
    {
        _ = RoleText.TryName(Name, out var name);
        _ = RoleText.TryDescription(Description, out var description);
        _ = RoleText.TryCodes(PermissionCodes, out var permissions);
        return CanonicalJson.Array().Text(name).Text(description).Texts(permissions.Select(static p => p.Code)).EndArray().ToUtf8Bytes();
    }
}

internal sealed class CreateRoleValidator : AbstractValidator<CreateRole>
{
    public CreateRoleValidator()
    {
        RuleFor(x => x.Name).Must(static v => RoleText.TryName(v, out _));
        RuleFor(x => x.Description).Must(static v => RoleText.TryDescription(v, out _));
        RuleFor(x => x.PermissionCodes).NotNull().Must(static v => RoleText.TryCodes(v, out _));
    }
}

internal sealed class CreateRoleAuthorizer(IdentityAccess access) : IRequestAuthorizer<CreateRole>
{
    public async ValueTask AuthorizeAsync(CreateRole request, OperationContext context, CancellationToken cancellationToken)
    {
        var (_, grants) = await access.ActorAsync(context, cancellationToken).ConfigureAwait(false);
        IdentityAccess.Require(grants, Permissions.RolesCreate, AccessScope.Global);
        _ = RoleText.TryCodes(request.PermissionCodes, out var permissions);
        foreach (var permission in permissions)
        {
            IdentityAccess.RequireDelegable(grants, permission, AccessScope.Global, null);
        }
    }
}

internal sealed class CreateRoleHandler(DatabaseSession session, AuditLog audit) : Mediator.ICommandHandler<CreateRole, RoleView>
{
    public async ValueTask<RoleView> Handle(CreateRole command, CancellationToken cancellationToken)
    {
        _ = RoleText.TryName(command.Name, out var name);
        _ = RoleText.TryDescription(command.Description, out var description);
        _ = RoleText.TryCodes(command.PermissionCodes, out var permissions);
        var id = UuidV7.New();
        await Rules.ConflictOnUniqueAsync(async () =>
        {
            await using var insert = session.Sql("""
                INSERT INTO identity_roles (id, name, description, version, created_at, updated_at)
                VALUES ($1, $2, $3, 1, clock_timestamp(), clock_timestamp())
                """).With(id).With(name).With(description);
            return await insert.ExecuteNonQueryAsync(cancellationToken).ConfigureAwait(false);
        }).ConfigureAwait(false);
        await RolePermissions.SetAsync(session, id, permissions, cancellationToken).ConfigureAwait(false);
        await audit.AppendAsync("identity.role.created", "identity.role", id, cancellationToken).ConfigureAwait(false);
        return await IdentityViews.LoadRoleAsync(session, id, cancellationToken).ConfigureAwait(false)
            ?? throw new VietstarException(ErrorCode.Internal);
    }
}

/// <summary>Replaces a role's permission rows with exactly the given set.</summary>
internal static class RolePermissions
{
    public static async Task SetAsync(DatabaseSession session, Guid role, IReadOnlyList<PermissionEntry> permissions, CancellationToken cancellationToken)
    {
        var codes = permissions.Select(static p => p.Code).ToArray();
        await session.Db<IdentityDbContext>().Set<RolePermissionRow>()
            .Where(p => p.RoleId == role && !codes.Contains(p.PermissionCode))
            .ExecuteDeleteAsync(cancellationToken).ConfigureAwait(false);
        await using var insert = session.Sql("""
            INSERT INTO identity_role_permissions (role_id, permission_code)
            SELECT $1, code FROM unnest($2::text[]) AS code
            ON CONFLICT DO NOTHING
            """).With(role).With(codes);
        await insert.ExecuteNonQueryAsync(cancellationToken).ConfigureAwait(false);
    }
}
