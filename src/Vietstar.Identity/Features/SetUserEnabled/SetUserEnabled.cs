using Vietstar.Application;
using Microsoft.EntityFrameworkCore;
using Vietstar.Database;
using Vietstar.Database.Persistence;
using Vietstar.Database.Pipeline;
using Vietstar.Identity.Access;
using Vietstar.Identity.Domain;
using Vietstar.Identity.Persistence;
using Vietstar.Identity.Sessions;
using Vietstar.Identity.Views;
using Vietstar.SharedKernel;

namespace Vietstar.Identity.Features.SetUserEnabled;

/// <summary>
/// Disables or re-enables an account. Disabling revokes every session at once (reason <c>account_disabled</c>) and
/// keeps at least one active permanent global administrator; the identity provider account is disabled and logged out
/// through the outbox.
/// </summary>
public sealed record SetUserEnabled(Guid UserId, long ExpectedVersion, bool Enabled) : IAppCommand<UserView>
{
    static string IAppCommand<UserView>.Name => "identity.user.set_enabled";
}

internal sealed class SetUserEnabledAuthorizer(IdentityAccess access) : IRequestAuthorizer<SetUserEnabled>
{
    public async ValueTask AuthorizeAsync(SetUserEnabled request, OperationContext context, CancellationToken cancellationToken)
    {
        await access.LockAdministratorRoleAsync(cancellationToken).ConfigureAwait(false);
        var (principal, grants) = await access.ActorAsync(context, cancellationToken).ConfigureAwait(false);
        IdentityAccess.Require(grants, Permissions.UsersDisable, AccessScope.Global);
        if (!request.Enabled && request.UserId == principal.UserId)
        {
            throw new VietstarException(ErrorCode.FailedPrecondition);
        }
        await access.RequireDominatesAsync(principal, grants, request.UserId, cancellationToken).ConfigureAwait(false);
    }
}

internal sealed class SetUserEnabledHandler(
    DatabaseSession session, IdentityAccess access, AuditLog audit, IRequestContext requestContext, IClock clock)
    : Mediator.ICommandHandler<SetUserEnabled, UserView>
{
    public async ValueTask<UserView> Handle(SetUserEnabled command, CancellationToken cancellationToken)
    {
        var status = await Accounts.LockAsync(session, command.UserId, command.ExpectedVersion, cancellationToken).ConfigureAwait(false);
        if ((status == "disabled") != command.Enabled)
        {
            throw new VietstarException(ErrorCode.FailedPrecondition);
        }
        string action;
        if (command.Enabled)
        {
            // Active again once the account has signed in at the identity provider; otherwise it still awaits activation.
            var identity = session.Db<IdentityDbContext>();
            await identity.Set<UserRow>()
                .Where(u => u.Id == command.UserId)
                .ExecuteUpdateAsync(set => set
                    .SetProperty(u => u.Status, u => identity.Set<ExternalIdentityRow>().Any(e => e.UserId == u.Id && e.LastLoginAt != null)
                        ? "active" : "pending_activation")
                    .SetProperty(u => u.Version, u => u.Version + 1)
                    .SetProperty(u => u.UpdatedAt, _ => PostgresFunctions.ClockTimestamp()), cancellationToken).ConfigureAwait(false);
            action = "identity.user.enabled";
        }
        else
        {
            await Accounts.SetStatusAsync(session, command.UserId, "disabled", cancellationToken).ConfigureAwait(false);
            await SessionStore.RevokeAllAsync(session, command.UserId, null, RevocationReason.AccountDisabled, cancellationToken).ConfigureAwait(false);
            var administrator = await access.LockAdministratorRoleAsync(cancellationToken).ConfigureAwait(false);
            await access.EnsureAdministratorRemainsAsync(administrator, cancellationToken).ConfigureAwait(false);
            action = "identity.user.disabled";
        }
        await audit.AppendAsync(action, "identity.user", command.UserId, cancellationToken).ConfigureAwait(false);
        var user = await IdentityViews.RequireUserAsync(session, command.UserId, cancellationToken).ConfigureAwait(false);
        IdentityEvents.Record(session, requestContext, clock, command.Enabled ? IdentityEvents.UserEnabled : IdentityEvents.UserDisabled, user.Id, user.Version);
        if (!command.Enabled)
        {
            IdentityEvents.Record(session, requestContext, clock, IdentityEvents.SessionsRevoked, user.Id, user.Version);
        }
        return user;
    }
}
