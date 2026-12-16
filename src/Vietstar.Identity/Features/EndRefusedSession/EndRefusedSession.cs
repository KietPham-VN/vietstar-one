using Mediator;
using Vietstar.Application;
using Vietstar.Database;
using Vietstar.Database.Pipeline;
using Vietstar.Identity.Domain;
using Vietstar.Identity.Features.CompleteOidcLogin;
using Vietstar.Identity.Views;
using Vietstar.SharedKernel;

namespace Vietstar.Identity.Features.EndRefusedSession;

/// <summary>
/// Revokes a browser session whose Keycloak login can no longer be refreshed (<c>invalid_grant</c>, or a binding the
/// key ring cannot open), with reason <c>idp_session_ended</c>. Sent by the BFF during session revalidation; returns
/// whether this call ended the session.
/// </summary>
public sealed record EndRefusedSession(Guid SessionId) : IAppCommand<bool>
{
    static string IAppCommand<bool>.Name => "identity.session.idp_ended";
}

internal sealed class EndRefusedSessionAuthorizer : IRequestAuthorizer<EndRefusedSession>
{
    public ValueTask AuthorizeAsync(EndRefusedSession request, OperationContext context, CancellationToken cancellationToken)
    {
        IdentityServices.RequireBff(context);
        return ValueTask.CompletedTask;
    }
}

internal sealed class EndRefusedSessionHandler(DatabaseSession session, AuditLog audit) : ICommandHandler<EndRefusedSession, bool>
{
    public async ValueTask<bool> Handle(EndRefusedSession command, CancellationToken cancellationToken)
    {
        await using var revoke = session.Sql(
                "UPDATE identity_sessions SET revoked_at = clock_timestamp(), revoked_reason = $2 WHERE id = $1 AND revoked_at IS NULL")
            .With(command.SessionId).With(RevocationReason.IdpSessionEnded.Code());
        if (await revoke.ExecuteNonQueryAsync(cancellationToken).ConfigureAwait(false) == 0)
        {
            return false;
        }
        await audit.AppendAsync("identity.session.revoked", "identity.session", command.SessionId, cancellationToken).ConfigureAwait(false);
        return true;
    }
}
