using Vietstar.Application;
using Vietstar.Database;
using Vietstar.Database.Pipeline;
using Vietstar.Identity.Sessions;
using Vietstar.Identity.Views;
using Vietstar.SharedKernel;

namespace Vietstar.Identity.Features.CompleteOidcLogin;

/// <summary>Well-known service principals of the identity module.</summary>
public static class IdentityServices
{
    /// <summary>The backend-for-frontend acting on a validated OIDC callback or logout token.</summary>
    public static readonly PrincipalId Bff = PrincipalId.From(Guid.Parse("01938000-0000-7000-8000-00000000b0ff"));

    /// <summary>Operator maintenance (admin CLI).</summary>
    public static readonly PrincipalId Maintenance = PrincipalId.From(Guid.Parse("01938000-0000-7000-8000-0000000000a1"));

    public static OperationContext BffContext() => OperationContext.System(Actor.Service(Bff));

    public static OperationContext MaintenanceContext() => OperationContext.System(Actor.Service(Maintenance));

    internal static void RequireBff(OperationContext context) => RequireService(context, Bff);

    internal static void RequireMaintenance(OperationContext context) => RequireService(context, Maintenance);

    private static void RequireService(OperationContext context, PrincipalId expected)
    {
        if (context.Actor is not Actor.ServiceActor service || service.Id != expected)
        {
            throw new VietstarException(context.Actor is Actor.AnonymousActor ? ErrorCode.Unauthenticated : ErrorCode.PermissionDenied);
        }
    }
}

/// <summary>The outcome of a validated OIDC login: a new browser session, or a refusal code for the login page.</summary>
public sealed record OidcLoginResult(NewSession? Session, Guid? UserId, string? Refusal)
{
    public const string AccountUnavailable = "account_unavailable";
}

/// <summary>
/// Turns a validated ID token into an application session. The account is found only through the provisioned
/// (issuer, subject) link, never by email. Unknown subjects and disabled accounts get no session. A pending
/// account becomes active on its first login. The provider tokens arrive already protected.
/// </summary>
public sealed record CompleteOidcLogin(
    string Issuer, string Subject, string? IdpSessionId, string ProtectedTokens, DateTimeOffset AccessExpiresAt, ClientInfo Client)
    : IAppCommand<OidcLoginResult>
{
    static string IAppCommand<OidcLoginResult>.Name => "identity.login.oidc";
}

internal sealed class CompleteOidcLoginAuthorizer : IRequestAuthorizer<CompleteOidcLogin>
{
    public ValueTask AuthorizeAsync(CompleteOidcLogin request, OperationContext context, CancellationToken cancellationToken)
    {
        IdentityServices.RequireBff(context);
        return ValueTask.CompletedTask;
    }
}

internal sealed class CompleteOidcLoginHandler(DatabaseSession session, AuditLog audit, SessionOptions options)
    : Mediator.ICommandHandler<CompleteOidcLogin, OidcLoginResult>
{
    public async ValueTask<OidcLoginResult> Handle(CompleteOidcLogin command, CancellationToken cancellationToken)
    {
        Guid user;
        string status;
        await using (var lookup = session.Sql("""
            SELECT u.id, u.status FROM identity_external_identities e
            JOIN identity_users u ON u.id = e.user_id
            WHERE e.issuer = $1 AND e.subject = $2
            FOR UPDATE OF e, u
            """).With(command.Issuer).With(command.Subject))
        await using (var reader = await lookup.ExecuteReaderAsync(cancellationToken).ConfigureAwait(false))
        {
            if (!await reader.ReadAsync(cancellationToken).ConfigureAwait(false))
            {
                return new OidcLoginResult(null, null, OidcLoginResult.AccountUnavailable);
            }
            user = reader.GetGuid(0);
            status = reader.GetString(1);
        }
        if (status == "disabled")
        {
            await audit.AppendAsync("identity.login.failed", "identity.user", user, null, cancellationToken).ConfigureAwait(false);
            return new OidcLoginResult(null, user, OidcLoginResult.AccountUnavailable);
        }
        if (status == "pending_activation")
        {
            await using (var activate = session.Sql("""
                UPDATE identity_users SET status = 'active', version = version + 1, updated_at = clock_timestamp() WHERE id = $1
                """).With(user))
            {
                await activate.ExecuteNonQueryAsync(cancellationToken).ConfigureAwait(false);
            }
            await audit.AppendAsync("identity.user.activated", "identity.user", user, user, cancellationToken).ConfigureAwait(false);
        }
        var created = await SessionStore.CreateAsync(session, options, user, SessionKind.Browser, command.Client, cancellationToken).ConfigureAwait(false);
        await using (var bind = session.Sql("""
            INSERT INTO identity_oidc_sessions (session_id, issuer, subject, idp_session_id, protected_tokens, access_expires_at, refreshed_at)
            VALUES ($1, $2, $3, $4, $5, $6, clock_timestamp())
            """)
            .With(created.Id.Value).With(command.Issuer).With(command.Subject)
            .With(command.IdpSessionId, NpgsqlTypes.NpgsqlDbType.Text).With(command.ProtectedTokens).With(command.AccessExpiresAt))
        {
            await bind.ExecuteNonQueryAsync(cancellationToken).ConfigureAwait(false);
        }
        await using (var seen = session.Sql(
            "UPDATE identity_external_identities SET last_login_at = clock_timestamp() WHERE issuer = $1 AND subject = $2")
            .With(command.Issuer).With(command.Subject))
        {
            await seen.ExecuteNonQueryAsync(cancellationToken).ConfigureAwait(false);
        }
        await audit.AppendAsync("identity.login.succeeded", "identity.session", created.Id.Value, user, cancellationToken).ConfigureAwait(false);
        return new OidcLoginResult(created, user, null);
    }
}
