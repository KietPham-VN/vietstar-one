using System.Net;
using Vietstar.SharedKernel;

namespace Vietstar.Identity.Sessions;

/// <summary>Browser sessions use the HttpOnly cookie over gRPC-Web; native sessions a bearer token over gRPC.</summary>
public enum SessionKind
{
    Browser,
    Native,
}

/// <summary>What the transport knows about the client, for session records. The address honours trusted proxies.</summary>
public sealed record ClientInfo(string UserAgent, IPAddress? Address);

/// <summary>A live application session.</summary>
public sealed record AuthenticatedSession(
    PrincipalId UserId,
    SessionId SessionId,
    DateTimeOffset IdleExpiresAt,
    DateTimeOffset AbsoluteExpiresAt);

/// <summary>
/// Resolves a presented session secret to a live session of the given kind, extending its idle deadline, or
/// returns null (expired, revoked, unknown, wrong kind, disabled user). Implemented by the identity module; the
/// transport calls it for every authenticated RPC, outside the command pipeline.
/// </summary>
public interface ISessionAuthenticator
{
    Task<AuthenticatedSession?> AuthenticateAsync(SecretToken token, SessionKind kind, ClientInfo client, CancellationToken cancellationToken);

    /// <summary>
    /// The live session a presented secret names, for signing it out: no touch and no revalidation at the identity
    /// provider, so a sign-out still revokes the session while the provider is unreachable. Never use it to admit a
    /// request; <see cref="AuthenticateAsync"/> does that.
    /// </summary>
    Task<AuthenticatedSession?> FindForSignOutAsync(SecretToken token, SessionKind kind, CancellationToken cancellationToken);
}
