using Microsoft.EntityFrameworkCore;
using Vietstar.Application;
using Vietstar.Database;
using Vietstar.Identity.Access;
using Vietstar.Identity.Persistence;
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
        return await session.Db<IdentityDbContext>().Set<OidcSessionRow>()
            .Where(o => o.SessionId == principal.SessionId)
            .Select(o => new ProviderSession(o.Issuer, o.IdpSessionId, o.ProtectedTokens))
            .FirstOrDefaultAsync(cancellationToken).ConfigureAwait(false);
    }
}
