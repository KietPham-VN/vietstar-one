using System.Net;

namespace Vietstar.Identity.Persistence;

public sealed class UserRow
{
    public Guid Id { get; set; }
    public string Username { get; set; } = string.Empty;
    public string Email { get; set; } = string.Empty;
    public string DisplayName { get; set; } = string.Empty;
    public string Status { get; set; } = string.Empty;
    public string? PasswordHash { get; set; }
    public DateTimeOffset? PasswordChangedAt { get; set; }
    public long Version { get; set; }
    public DateTimeOffset CreatedAt { get; set; }
    public DateTimeOffset UpdatedAt { get; set; }
}

public sealed class PermissionRow
{
    public string Code { get; set; } = string.Empty;
    public string Description { get; set; } = string.Empty;
    public DateTimeOffset CreatedAt { get; set; }
    public DateTimeOffset? DeprecatedAt { get; set; }
}

public sealed class RoleRow
{
    public Guid Id { get; set; }
    public string Name { get; set; } = string.Empty;
    public string Description { get; set; } = string.Empty;
    public string? SystemKey { get; set; }
    public long Version { get; set; }
    public DateTimeOffset CreatedAt { get; set; }
    public DateTimeOffset UpdatedAt { get; set; }
    public DateTimeOffset? DeletedAt { get; set; }
}

public sealed class RolePermissionRow
{
    public Guid RoleId { get; set; }
    public string PermissionCode { get; set; } = string.Empty;
}

/// <summary>Common shape of direct grants and role assignments (scope, lifetime, provenance).</summary>
public abstract class ScopedGrantRow
{
    public Guid Id { get; set; }
    public Guid UserId { get; set; }
    public string ScopeKind { get; set; } = "global";
    public string? ScopeType { get; set; }
    public Guid? ScopeId { get; set; }
    public Guid? GrantedBy { get; set; }
    public DateTimeOffset GrantedAt { get; set; }
    public DateTimeOffset? ExpiresAt { get; set; }
    public DateTimeOffset? RevokedAt { get; set; }
    public Guid? RevokedBy { get; set; }
}

public sealed class PermissionGrantRow : ScopedGrantRow
{
    public string PermissionCode { get; set; } = string.Empty;
}

public sealed class RoleAssignmentRow : ScopedGrantRow
{
    public Guid RoleId { get; set; }
}

public sealed class SessionRow
{
    public Guid Id { get; set; }
    public Guid UserId { get; set; }
    public byte[] TokenHash { get; set; } = [];
    public string Kind { get; set; } = "browser";
    public DateTimeOffset CreatedAt { get; set; }
    public DateTimeOffset LastSeenAt { get; set; }
    public DateTimeOffset IdleExpiresAt { get; set; }
    public DateTimeOffset AbsoluteExpiresAt { get; set; }
    public DateTimeOffset? RevokedAt { get; set; }
    public string? RevokedReason { get; set; }
    public string UserAgent { get; set; } = string.Empty;
    public IPAddress? ClientIp { get; set; }
}

/// <summary>Legacy activation and reset tokens. Kept for rollback; Keycloak owns these flows now.</summary>
public sealed class PasswordTokenRow
{
    public Guid Id { get; set; }
    public Guid UserId { get; set; }
    public string Purpose { get; set; } = string.Empty;
    public byte[] TokenHash { get; set; } = [];
    public DateTimeOffset CreatedAt { get; set; }
    public DateTimeOffset ExpiresAt { get; set; }
    public DateTimeOffset? ConsumedAt { get; set; }
}

/// <summary>Legacy sign-in throttle. Kept for rollback; Keycloak brute-force detection replaces it.</summary>
public sealed class AuthThrottleRow
{
    public string Bucket { get; set; } = string.Empty;
    public byte[] KeyHash { get; set; } = [];
    public DateTimeOffset WindowStartedAt { get; set; }
    public int Attempts { get; set; }
    public DateTimeOffset? BlockedUntil { get; set; }
    public DateTimeOffset UpdatedAt { get; set; }
}

/// <summary>
/// Links an account at the identity provider (issuer, subject) to a business user. Created only by provisioning,
/// never by matching an email address.
/// </summary>
public sealed class ExternalIdentityRow
{
    public string Issuer { get; set; } = string.Empty;
    public string Subject { get; set; } = string.Empty;
    public Guid UserId { get; set; }
    public DateTimeOffset LinkedAt { get; set; }
    public DateTimeOffset? LastLoginAt { get; set; }
}

/// <summary>
/// The identity-provider side of a browser session: the provider's session id and the tokens (refresh token, ID
/// token hint) protected with ASP.NET Core Data Protection. Tokens never reach the browser.
/// </summary>
public sealed class OidcSessionRow
{
    public Guid SessionId { get; set; }
    public string Issuer { get; set; } = string.Empty;
    public string Subject { get; set; } = string.Empty;
    public string? IdpSessionId { get; set; }
    public string ProtectedTokens { get; set; } = string.Empty;
    public DateTimeOffset AccessExpiresAt { get; set; }
    public DateTimeOffset RefreshedAt { get; set; }
    public DateTimeOffset? RefreshClaimedUntil { get; set; }
}

/// <summary>Back-channel logout tokens already processed (replay protection), kept until they expire.</summary>
public sealed class LogoutTokenRow
{
    public string Issuer { get; set; } = string.Empty;
    public string TokenId { get; set; } = string.Empty;
    public DateTimeOffset ExpiresAt { get; set; }
    public DateTimeOffset ReceivedAt { get; set; }
}
