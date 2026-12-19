using FluentValidation;
using NpgsqlTypes;
using Vietstar.Application;
using Vietstar.Database;
using Vietstar.Database.Pipeline;
using Vietstar.Identity.Access;
using Vietstar.Identity.Domain;
using Vietstar.Identity.Views;
using Vietstar.SharedKernel;

namespace Vietstar.Identity.Features.CreatePermissionGrant;

/// <summary>Grants one catalog permission directly to another user at one scope, within the granter's own delegable authority.</summary>
public sealed record CreatePermissionGrant(Guid UserId, string Code, AccessScope Scope, DateTimeOffset? ExpiresAt) : IAppCommand<GrantView>
{
    static string IAppCommand<GrantView>.Name => "identity.permission.grant";

    internal PermissionEntry Permission => Permissions.Parse(Code?.Trim()) ?? throw new VietstarException(ErrorCode.InvalidInput);
}

internal sealed class CreatePermissionGrantValidator : AbstractValidator<CreatePermissionGrant>
{
    public CreatePermissionGrantValidator(IClock clock)
    {
        RuleFor(x => x.Code).Must(static v => Permissions.Parse(v?.Trim()) is not null);
        RuleFor(x => x.Scope).NotNull();
        RuleFor(x => x.ExpiresAt).Must(v => Rules.ValidExpiry(v, clock));
    }
}

internal sealed class CreatePermissionGrantAuthorizer(IdentityAccess access, IEnumerable<IScopeRegistry> scopes) : IRequestAuthorizer<CreatePermissionGrant>
{
    public async ValueTask AuthorizeAsync(CreatePermissionGrant request, OperationContext context, CancellationToken cancellationToken)
    {
        var (principal, grants) = await access.ActorAsync(context, cancellationToken).ConfigureAwait(false);
        IdentityAccess.Require(grants, Permissions.PermissionsGrant, request.Scope);
        IdentityAccess.RequireOther(principal, request.UserId);
        IdentityAccess.RequireDelegable(grants, request.Permission, request.Scope, request.ExpiresAt);
        if (!await ScopeRegistries.AcceptAsync(scopes, access.Session, request.Scope, [request.Permission.Code], cancellationToken).ConfigureAwait(false))
        {
            throw new VietstarException(ErrorCode.InvalidInput);
        }
        await access.RequireUserExistsAsync(request.UserId, cancellationToken).ConfigureAwait(false);
    }
}

internal sealed class CreatePermissionGrantHandler(DatabaseSession session, IdentityAccess access, AuditLog audit, IRequestContext requestContext)
    : Mediator.ICommandHandler<CreatePermissionGrant, GrantView>
{
    public async ValueTask<GrantView> Handle(CreatePermissionGrant command, CancellationToken cancellationToken)
    {
        await access.RetireExpiredAsync(command.UserId, cancellationToken).ConfigureAwait(false);
        var id = UuidV7.New();
        var scope = command.Scope.ToDb();
        await Rules.ConflictOnUniqueAsync(async () =>
        {
            await using var insert = session.Sql("""
                INSERT INTO identity_permission_grants (
                    id, user_id, permission_code, scope_kind, scope_type, scope_id, granted_by, granted_at, expires_at
                ) VALUES ($1, $2, $3, $4, $5, $6, $7, clock_timestamp(), $8)
                """)
                .With(id).With(command.UserId).With(command.Permission.Code).With(scope.Kind)
                .With(scope.Type, NpgsqlDbType.Text).With(scope.Id, NpgsqlDbType.Uuid)
                .With(requestContext.Current.Actor.AuditActorId, NpgsqlDbType.Uuid).With(command.ExpiresAt, NpgsqlDbType.TimestampTz);
            return await insert.ExecuteNonQueryAsync(cancellationToken).ConfigureAwait(false);
        }).ConfigureAwait(false);
        await audit.AppendAsync("identity.permission.granted", "identity.permission_grant", id, cancellationToken).ConfigureAwait(false);
        return await IdentityViews.LoadGrantAsync(session, id, cancellationToken).ConfigureAwait(false)
            ?? throw new VietstarException(ErrorCode.Internal);
    }
}
