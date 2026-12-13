using FluentValidation;
using Vietstar.Application;
using Vietstar.Database;
using Vietstar.Database.Pipeline;
using Vietstar.Identity.Access;
using Vietstar.Identity.Domain;
using Vietstar.Identity.Features.BootstrapAdministrator;
using Vietstar.Identity.Features.CompleteOidcLogin;
using Vietstar.Identity.Sessions;
using Vietstar.Identity.Views;
using Vietstar.SharedKernel;

namespace Vietstar.Identity.Features.RecoverAdministrator;

/// <summary>
/// Break-glass recovery of an existing account (legacy <c>recover_admin</c>): reactivates it, revokes its sessions
/// and legacy links, and ensures a permanent global Administrator assignment. Keycloak re-enables the account and
/// ends its sessions through the outbox; a new password is set there (required action or temporary credential).
/// </summary>
public sealed record RecoverAdministrator(string Username) : IAppCommand<Guid>
{
    static string IAppCommand<Guid>.Name => "identity.admin.recover";
}

internal sealed class RecoverAdministratorValidator : AbstractValidator<RecoverAdministrator>
{
    public RecoverAdministratorValidator() => RuleFor(x => x.Username).Must(static v => Username.TryParse(v, out _));
}

internal sealed class RecoverAdministratorAuthorizer : IRequestAuthorizer<RecoverAdministrator>
{
    public ValueTask AuthorizeAsync(RecoverAdministrator request, OperationContext context, CancellationToken cancellationToken)
    {
        IdentityServices.RequireMaintenance(context);
        return ValueTask.CompletedTask;
    }
}

internal sealed class RecoverAdministratorHandler(DatabaseSession session, IdentityAccess access, AuditLog audit, IRequestContext requestContext, IClock clock)
    : Mediator.ICommandHandler<RecoverAdministrator, Guid>
{
    public async ValueTask<Guid> Handle(RecoverAdministrator command, CancellationToken cancellationToken)
    {
        var role = await access.LockAdministratorRoleAsync(cancellationToken).ConfigureAwait(false);
        Guid id;
        await using (var find = session.Sql("SELECT id FROM identity_users WHERE username = $1 FOR UPDATE").With(Username.Parse(command.Username).Value))
        {
            id = await find.ExecuteScalarAsync(cancellationToken).ConfigureAwait(false) as Guid? ?? throw new VietstarException(ErrorCode.NotFound);
        }
        await using (var activate = session.Sql(
            "UPDATE identity_users SET status = 'active', version = version + 1, updated_at = clock_timestamp() WHERE id = $1").With(id))
        {
            await activate.ExecuteNonQueryAsync(cancellationToken).ConfigureAwait(false);
        }
        await SessionStore.RevokeAllAsync(session, id, null, RevocationReason.PasswordReset, cancellationToken).ConfigureAwait(false);
        await using (var consume = session.Sql(
            "UPDATE identity_password_tokens SET consumed_at = clock_timestamp() WHERE user_id = $1 AND consumed_at IS NULL").With(id))
        {
            await consume.ExecuteNonQueryAsync(cancellationToken).ConfigureAwait(false);
        }
        await Administrators.AssignAsync(session, id, role, cancellationToken).ConfigureAwait(false);
        await audit.AppendAsync("identity.admin.recovered", "identity.user", id, null, cancellationToken).ConfigureAwait(false);
        var user = await IdentityViews.RequireUserAsync(session, id, cancellationToken).ConfigureAwait(false);
        IdentityEvents.Record(session, requestContext, clock, IdentityEvents.UserEnabled, id, user.Version);
        IdentityEvents.Record(session, requestContext, clock, IdentityEvents.SessionsRevoked, id, user.Version);
        return id;
    }
}
