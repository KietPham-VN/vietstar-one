using Vietstar.Application;
using Vietstar.Database;
using Vietstar.Identity.Access;
using Vietstar.Identity.Views;
using Vietstar.SharedKernel;

namespace Vietstar.Identity.Features.GetProviderSession;

/// <summary>The identity-provider binding of the caller's session; the tokens stay protected (Data Protection).</summary>
public sealed record ProviderSession(string Issuer, string? IdpSessionId, string ProtectedTokens);

/// <summary>Read by the logout endpoint to build the RP-initiated logout (<c>id_token_hint</c>). Null for sessions without a provider login.</summary>
public sealed record GetProviderSession : IAppQuery<ProviderSession?>
{
    static string IAppQuery<ProviderSession?>.Name => "identity.session.provider";
}

internal sealed class GetProviderSessionAuthorizer(IdentityAccess access) : IRequestAuthorizer<GetProviderSession>
{
    public async ValueTask AuthorizeAsync(GetProviderSession request, OperationContext context, CancellationToken cancellationToken) =>
        await access.RequireSelfAsync(context, GrantLock.None, cancellationToken).ConfigureAwait(false);
}

internal sealed class GetProviderSessionHandler(DatabaseSession session, IRequestContext requestContext) : Mediator.IQueryHandler<GetProviderSession, ProviderSession?>
{
    public async ValueTask<ProviderSession?> Handle(GetProviderSession query, CancellationToken cancellationToken)
    {
        var principal = Principal.FromContext(requestContext.Current);
        await using var command = session.Sql("SELECT issuer, idp_session_id, protected_tokens FROM identity_oidc_sessions WHERE session_id = $1")
            .With(principal.SessionId);
        await using var reader = await command.ExecuteReaderAsync(cancellationToken).ConfigureAwait(false);
        return await reader.ReadAsync(cancellationToken).ConfigureAwait(false)
            ? new ProviderSession(reader.GetString(0), reader.IsDBNull(1) ? null : reader.GetString(1), reader.GetString(2))
            : null;
    }
}
