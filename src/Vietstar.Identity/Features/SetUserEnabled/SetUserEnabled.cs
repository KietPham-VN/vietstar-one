using Vietstar.Application;
using Vietstar.Database;
using Vietstar.Database.Pipeline;
using Vietstar.Identity.Access;
using Vietstar.Identity.Domain;
using Vietstar.Identity.Sessions;
using Vietstar.Identity.Views;
using Vietstar.SharedKernel;

namespace Vietstar.Identity.Features.SetUserEnabled;

/// <summary>
/// Disables or re-enables an account. Disabling revokes every session at once (reason <c>account_disabled</c>),
/// retires legacy links and keeps at least one active permanent global administrator; the identity provider
/// account is disabled and logged out through the outbox.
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
        string status;
        await using (var current = session.Sql("SELECT status, version FROM identity_users WHERE id = $1 FOR UPDATE").With(command.UserId))
        await using (var reader = await current.ExecuteReaderAsync(cancellationToken).ConfigureAwait(false))
        {
            if (!await reader.ReadAsync(cancellationToken).ConfigureAwait(false))
            {
                throw new VietstarException(ErrorCode.NotFound);
            }
            if (reader.GetInt64(1) != command.ExpectedVersion)
            {
                throw new VietstarException(ErrorCode.ConcurrencyConflict);
            }
            status = reader.GetString(0);
        }
        if ((status == "disabled") != command.Enabled)
        {
            throw new VietstarException(ErrorCode.FailedPrecondition);
        }
        string action;
        if (command.Enabled)
        {
            // Active again once the account has signed in before (legacy: has a password); otherwise it still awaits activation.
            await using var enable = session.Sql("""
                UPDATE identity_users
                SET status = CASE WHEN password_hash IS NOT NULL OR EXISTS (
                        SELECT 1 FROM identity_external_identities e WHERE e.user_id = identity_users.id AND e.last_login_at IS NOT NULL
                    ) THEN 'active' ELSE 'pending_activation' END,
                    version = version + 1, updated_at = clock_timestamp()
                WHERE id = $1
                """).With(command.UserId);
            await enable.ExecuteNonQueryAsync(cancellationToken).ConfigureAwait(false);
            action = "identity.user.enabled";
        }
        else
        {
            await using (var disable = session.Sql(
                "UPDATE identity_users SET status = 'disabled', version = version + 1, updated_at = clock_timestamp() WHERE id = $1").With(command.UserId))
            {
                await disable.ExecuteNonQueryAsync(cancellationToken).ConfigureAwait(false);
            }
            await SessionStore.RevokeAllAsync(session, command.UserId, null, RevocationReason.AccountDisabled, cancellationToken).ConfigureAwait(false);
            await using (var consume = session.Sql(
                "UPDATE identity_password_tokens SET consumed_at = clock_timestamp() WHERE user_id = $1 AND consumed_at IS NULL").With(command.UserId))
            {
                await consume.ExecuteNonQueryAsync(cancellationToken).ConfigureAwait(false);
            }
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
