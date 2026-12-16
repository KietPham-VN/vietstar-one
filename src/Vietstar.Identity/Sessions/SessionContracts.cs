using System.Net;
using Vietstar.SharedKernel;

namespace Vietstar.Identity.Sessions;

/// <summary>What the transport knows about the client, for session records. The address honours trusted proxies.</summary>
public sealed record ClientInfo(string UserAgent, IPAddress? Address);

/// <summary>A live application session.</summary>
public sealed record AuthenticatedSession(
    PrincipalId UserId,
    SessionId SessionId,
    DateTimeOffset IdleExpiresAt,
    DateTimeOffset AbsoluteExpiresAt);

/// <summary>
/// Resolves a presented browser-session secret (the HttpOnly cookie) to a live session, extending its idle deadline,
/// or returns null (expired, revoked, unknown, not a browser session, disabled user). Implemented by the identity
/// module; the transport calls it for every authenticated RPC, outside the command pipeline.
/// </summary>
public interface ISessionAuthenticator
{
    Task<AuthenticatedSession?> AuthenticateAsync(SecretToken token, ClientInfo client, CancellationToken cancellationToken);

    /// <summary>
    /// The live session a presented secret names, for signing it out: no touch and no revalidation at the identity
    /// provider, so a sign-out still revokes the session while the provider is unreachable. Never use it to admit a
    /// request; <see cref="AuthenticateAsync"/> does that.
    /// </summary>
    Task<AuthenticatedSession?> FindForSignOutAsync(SecretToken token, CancellationToken cancellationToken);
}
