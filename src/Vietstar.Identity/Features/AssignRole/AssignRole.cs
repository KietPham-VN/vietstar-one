using FluentValidation;
using NpgsqlTypes;
using Vietstar.Application;
using Vietstar.Database;
using Vietstar.Database.Pipeline;
using Vietstar.Identity.Access;
using Vietstar.Identity.Domain;
using Vietstar.Identity.Views;
using Vietstar.SharedKernel;

namespace Vietstar.Identity.Features.AssignRole;

/// <summary>
/// Assigns a role to another user at one scope, optionally until a deadline. The assigner must hold
/// <c>identity.roles.assign</c> there and be able to delegate every permission of the role for as long.
/// System roles are assigned only globally and permanently.
/// </summary>
public sealed record AssignRole(Guid UserId, Guid RoleId, AccessScope Scope, DateTimeOffset? ExpiresAt) : IAppCommand<AssignmentView>
{
    static string IAppCommand<AssignmentView>.Name => "identity.role.assign";
}

internal sealed class AssignRoleValidator : AbstractValidator<AssignRole>
{
    public AssignRoleValidator(IClock clock)
    {
        RuleFor(x => x.Scope).NotNull();
        RuleFor(x => x.ExpiresAt).Must(v => Rules.ValidExpiry(v, clock));
    }
}

internal sealed class AssignRoleAuthorizer(IdentityAccess access, IEnumerable<IScopeRegistry> scopes) : IRequestAuthorizer<AssignRole>
{
    public async ValueTask AuthorizeAsync(AssignRole request, OperationContext context, CancellationToken cancellationToken)
    {
        await access.ShareAdministratorRoleAsync(cancellationToken).ConfigureAwait(false);
        var (principal, grants) = await access.ActorAsync(context, cancellationToken).ConfigureAwait(false);
        IdentityAccess.Require(grants, Permissions.RolesAssign, request.Scope);
        IdentityAccess.RequireOther(principal, request.UserId);
        bool system;
        await using (var command = access.Session.Sql(
            "SELECT system_key IS NOT NULL FROM identity_roles WHERE id = $1 AND deleted_at IS NULL FOR SHARE").With(request.RoleId))
        {
            system = await command.ExecuteScalarAsync(cancellationToken).ConfigureAwait(false) as bool?
                ?? throw new VietstarException(ErrorCode.NotFound);
        }
        var role = await IdentityViews.LoadRoleAsync(access.Session, request.RoleId, cancellationToken).ConfigureAwait(false)
            ?? throw new VietstarException(ErrorCode.NotFound);
        foreach (var permission in IdentityViews.CodesOf(role))
        {
            IdentityAccess.RequireDelegable(grants, permission, request.Scope, request.ExpiresAt);
        }
        if (system && (request.Scope is not AccessScope.GlobalScope || request.ExpiresAt is not null))
        {
            throw new VietstarException(ErrorCode.InvalidInput);
        }
        if (!await ScopeRegistries.AcceptAsync(scopes, access.Session, request.Scope, [.. IdentityViews.CodesOf(role).Select(static p => p.Code)], cancellationToken).ConfigureAwait(false))
        {
            throw new VietstarException(ErrorCode.InvalidInput);
        }
        await access.RequireUserExistsAsync(request.UserId, cancellationToken).ConfigureAwait(false);
    }
}

internal sealed class AssignRoleHandler(DatabaseSession session, IdentityAccess access, AuditLog audit, IRequestContext requestContext)
    : Mediator.ICommandHandler<AssignRole, AssignmentView>
{
    public async ValueTask<AssignmentView> Handle(AssignRole command, CancellationToken cancellationToken)
    {
        await access.RetireExpiredAsync(command.UserId, cancellationToken).ConfigureAwait(false);
        var id = UuidV7.New();
        var scope = command.Scope.ToDb();
        await Rules.ConflictOnUniqueAsync(async () =>
        {
            await using var insert = session.Sql("""
                INSERT INTO identity_role_assignments (
                    id, user_id, role_id, scope_kind, scope_type, scope_id, granted_by, granted_at, expires_at
                ) VALUES ($1, $2, $3, $4, $5, $6, $7, clock_timestamp(), $8)
                """)
                .With(id).With(command.UserId).With(command.RoleId).With(scope.Kind)
                .With(scope.Type, NpgsqlDbType.Text).With(scope.Id, NpgsqlDbType.Uuid)
                .With(requestContext.Current.Actor.AuditActorId, NpgsqlDbType.Uuid).With(command.ExpiresAt, NpgsqlDbType.TimestampTz);
            return await insert.ExecuteNonQueryAsync(cancellationToken).ConfigureAwait(false);
        }).ConfigureAwait(false);
        await audit.AppendAsync("identity.role.assigned", "identity.role_assignment", id, cancellationToken).ConfigureAwait(false);
        return await IdentityViews.LoadAssignmentAsync(session, id, cancellationToken).ConfigureAwait(false)
            ?? throw new VietstarException(ErrorCode.Internal);
    }
}
