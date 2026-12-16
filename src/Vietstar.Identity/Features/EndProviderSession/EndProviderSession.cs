using Microsoft.EntityFrameworkCore;
using Vietstar.Application;
using Vietstar.Database;
using Vietstar.Database.Persistence;
using Vietstar.Database.Pipeline;
using Vietstar.Identity.Domain;
using Vietstar.Identity.Features.CompleteOidcLogin;
using Vietstar.Identity.Persistence;
using Vietstar.Identity.Views;
using Vietstar.SharedKernel;

namespace Vietstar.Identity.Features.EndProviderSession;

public enum LogoutTokenOutcome
{
    Processed,
    Replayed,
}

/// <summary>
/// Applies a validated OIDC back-channel logout token: records its <c>jti</c> until it expires (a replay is
/// refused) and revokes the sessions bound to the provider session <c>sid</c>, or else every session of the
/// user linked to <c>sub</c> (reason <c>idp_logout</c>).
/// </summary>
public sealed record EndProviderSession(string Issuer, string TokenId, DateTimeOffset TokenExpiresAt, string? IdpSessionId, string? Subject)
    : IAppCommand<LogoutTokenOutcome>
{
    static string IAppCommand<LogoutTokenOutcome>.Name => "identity.session.idp_logout";
}

internal sealed class EndProviderSessionAuthorizer : IRequestAuthorizer<EndProviderSession>
{
    public ValueTask AuthorizeAsync(EndProviderSession request, OperationContext context, CancellationToken cancellationToken)
    {
        IdentityServices.RequireBff(context);
        return ValueTask.CompletedTask;
    }
}

internal sealed class EndProviderSessionHandler(DatabaseSession session, AuditLog audit) : Mediator.ICommandHandler<EndProviderSession, LogoutTokenOutcome>
{
    public async ValueTask<LogoutTokenOutcome> Handle(EndProviderSession command, CancellationToken cancellationToken)
    {
        await session.Db<IdentityDbContext>().Set<LogoutTokenRow>()
            .Where(t => t.ExpiresAt < PostgresFunctions.ClockTimestamp())
            .ExecuteDeleteAsync(cancellationToken).ConfigureAwait(false);
        await using (var remember = session.Sql("""
            INSERT INTO identity_logout_tokens (issuer, token_id, expires_at, received_at) VALUES ($1, $2, $3, clock_timestamp())
            ON CONFLICT DO NOTHING
            """).With(command.Issuer).With(command.TokenId).With(command.TokenExpiresAt))
        {
            if (await remember.ExecuteNonQueryAsync(cancellationToken).ConfigureAwait(false) == 0)
            {
                return LogoutTokenOutcome.Replayed;
            }
        }
        var sql = command.IdpSessionId is not null
            ? """
              UPDATE identity_sessions s SET revoked_at = clock_timestamp(), revoked_reason = $3
              FROM identity_oidc_sessions o
              WHERE o.session_id = s.id AND o.issuer = $1 AND o.idp_session_id = $2 AND s.revoked_at IS NULL
              RETURNING s.id
              """
            : """
              UPDATE identity_sessions s SET revoked_at = clock_timestamp(), revoked_reason = $3
              FROM identity_external_identities e
              WHERE e.user_id = s.user_id AND e.issuer = $1 AND e.subject = $2 AND s.revoked_at IS NULL
              RETURNING s.id
              """;
        var revoked = new List<Guid>();
        await using (var revoke = session.Sql(sql)
            .With(command.Issuer).With(command.IdpSessionId ?? command.Subject ?? string.Empty).With(RevocationReason.IdpLogout.Code()))
        await using (var reader = await revoke.ExecuteReaderAsync(cancellationToken).ConfigureAwait(false))
        {
            while (await reader.ReadAsync(cancellationToken).ConfigureAwait(false))
            {
                revoked.Add(reader.GetGuid(0));
            }
        }
        foreach (var id in revoked)
        {
            await audit.AppendAsync("identity.session.revoked", "identity.session", id, cancellationToken).ConfigureAwait(false);
        }
        return LogoutTokenOutcome.Processed;
    }
}
