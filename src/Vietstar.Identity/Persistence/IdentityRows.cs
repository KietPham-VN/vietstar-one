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
