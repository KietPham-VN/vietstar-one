using FluentValidation;
using Microsoft.EntityFrameworkCore;
using Vietstar.Application;
using Vietstar.Database;
using Vietstar.Database.Persistence;
using Vietstar.Database.Pipeline;
using Vietstar.Identity.Access;
using Vietstar.Identity.Domain;
using Vietstar.Identity.Features.CreateRole;
using Vietstar.Identity.Persistence;
using Vietstar.Identity.Views;
using Vietstar.SharedKernel;

namespace Vietstar.Identity.Features.UpdateRole;

/// <summary>Edits a custom role. Both the old and the new permissions must be delegable by the editor; system roles are fixed.</summary>
public sealed record UpdateRole(Guid RoleId, long ExpectedVersion, string Name, string Description, IReadOnlyList<string> PermissionCodes)
    : IAppCommand<RoleView>
{
    static string IAppCommand<RoleView>.Name => "identity.role.update";
}

internal sealed class UpdateRoleValidator : AbstractValidator<UpdateRole>
{
    public UpdateRoleValidator()
    {
        RuleFor(x => x.Name).Must(static v => RoleText.TryName(v, out _));
        RuleFor(x => x.Description).Must(static v => RoleText.TryDescription(v, out _));
        RuleFor(x => x.PermissionCodes).NotNull().Must(static v => RoleText.TryCodes(v, out _));
    }
}

internal sealed class UpdateRoleAuthorizer(IdentityAccess access) : IRequestAuthorizer<UpdateRole>
{
    public async ValueTask AuthorizeAsync(UpdateRole request, OperationContext context, CancellationToken cancellationToken)
    {
        var (_, grants) = await access.ActorAsync(context, cancellationToken).ConfigureAwait(false);
        IdentityAccess.Require(grants, Permissions.RolesUpdate, AccessScope.Global);
        var role = await IdentityViews.LoadRoleAsync(access.Session, request.RoleId, cancellationToken).ConfigureAwait(false)
            ?? throw new VietstarException(ErrorCode.NotFound);
        if (role.System)
        {
            throw new VietstarException(ErrorCode.FailedPrecondition);
        }
        _ = RoleText.TryCodes(request.PermissionCodes, out var wanted);
        foreach (var permission in IdentityViews.CodesOf(role).Concat(wanted))
        {
            IdentityAccess.RequireDelegable(grants, permission, AccessScope.Global, null);
        }
    }
}

internal sealed class UpdateRoleHandler(DatabaseSession session, IdentityAccess access, AuditLog audit, IRequestContext requestContext)
    : Mediator.ICommandHandler<UpdateRole, RoleView>
{
    public async ValueTask<RoleView> Handle(UpdateRole command, CancellationToken cancellationToken)
    {
        await RoleLock.LockForChangeAsync(session, command.RoleId, command.ExpectedVersion, cancellationToken).ConfigureAwait(false);
        // Re-check against the locked role: its permissions may have changed since authorization read them.
        var role = await IdentityViews.LoadRoleAsync(session, command.RoleId, cancellationToken).ConfigureAwait(false)
            ?? throw new VietstarException(ErrorCode.NotFound);
        var (_, grants) = await access.ActorAsync(requestContext.Current, cancellationToken).ConfigureAwait(false);
        foreach (var permission in IdentityViews.CodesOf(role))
        {
            IdentityAccess.RequireDelegable(grants, permission, AccessScope.Global, null);
        }
        _ = RoleText.TryName(command.Name, out var name);
        _ = RoleText.TryDescription(command.Description, out var description);
        _ = RoleText.TryCodes(command.PermissionCodes, out var permissions);
        await Rules.ConflictOnUniqueAsync(() => session.Db<IdentityDbContext>().Set<RoleRow>()
            .Where(r => r.Id == command.RoleId)
            .ExecuteUpdateAsync(set => set
                .SetProperty(r => r.Name, name)
                .SetProperty(r => r.Description, description)
                .SetProperty(r => r.Version, r => r.Version + 1)
                .SetProperty(r => r.UpdatedAt, _ => PostgresFunctions.ClockTimestamp()), cancellationToken)).ConfigureAwait(false);
        await RolePermissions.SetAsync(session, command.RoleId, permissions, cancellationToken).ConfigureAwait(false);
        await audit.AppendAsync("identity.role.updated", "identity.role", command.RoleId, cancellationToken).ConfigureAwait(false);
        return await IdentityViews.LoadRoleAsync(session, command.RoleId, cancellationToken).ConfigureAwait(false)
            ?? throw new VietstarException(ErrorCode.Internal);
    }
}

internal static class RoleLock
{
    /// <summary>Locks a live custom role and checks its version (NOT_FOUND, FAILED_PRECONDITION for system roles, ABORTED).</summary>
    public static async Task LockForChangeAsync(DatabaseSession session, Guid role, long expectedVersion, CancellationToken cancellationToken)
    {
        await using var current = session.Sql(
            "SELECT version, system_key IS NOT NULL FROM identity_roles WHERE id = $1 AND deleted_at IS NULL FOR UPDATE").With(role);
        await using var reader = await current.ExecuteReaderAsync(cancellationToken).ConfigureAwait(false);
        if (!await reader.ReadAsync(cancellationToken).ConfigureAwait(false))
        {
            throw new VietstarException(ErrorCode.NotFound);
        }
        if (reader.GetBoolean(1))
        {
            throw new VietstarException(ErrorCode.FailedPrecondition);
        }
        if (reader.GetInt64(0) != expectedVersion)
        {
            throw new VietstarException(ErrorCode.ConcurrencyConflict);
        }
    }
}
