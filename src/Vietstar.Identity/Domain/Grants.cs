using Vietstar.Application;
using Vietstar.SharedKernel;

namespace Vietstar.Identity.Domain;

/// <summary>Database representation of a scope: kind, resource type and resource id.</summary>
public readonly record struct ScopeColumns(string Kind, string? Type, Guid? Id);

/// <summary>Scope rules of the legacy <c>Scope</c>: validation, persistence and delegation coverage.</summary>
public static class Scopes
{
    /// <summary>A resource type is <c>module.kind</c>, each part 1-64 of lowercase letters, digits and '_', starting with a letter.</summary>
    public static bool IsValidResourceType(string? resourceType)
    {
        if (resourceType is null)
        {
            return false;
        }
        var dot = resourceType.IndexOf('.', StringComparison.Ordinal);
        if (dot < 0)
        {
            return false;
        }
        return Part(resourceType[..dot]) && Part(resourceType[(dot + 1)..]);

        static bool Part(string part) =>
            part.Length is >= 1 and <= 64 && char.IsAsciiLetterLower(part[0])
            && part.All(static c => char.IsAsciiLetterLower(c) || char.IsAsciiDigit(c) || c == '_');
    }

    public static AccessScope Resource(string resourceType, Guid id) =>
        IsValidResourceType(resourceType) ? AccessScope.Resource(resourceType, id) : throw new VietstarException(ErrorCode.InvalidInput);

    public static ScopeColumns ToDb(this AccessScope scope) => scope switch
    {
        AccessScope.GlobalScope => new ScopeColumns("global", null, null),
        AccessScope.BranchScope branch => new ScopeColumns("branch", null, branch.Id),
        AccessScope.WarehouseScope warehouse => new ScopeColumns("warehouse", null, warehouse.Id),
        AccessScope.ResourceScope resource => new ScopeColumns("resource", resource.Type, resource.Id),
        _ => throw new ArgumentOutOfRangeException(nameof(scope)),
    };

    public static AccessScope? FromDb(string kind, string? type, Guid? id) => (kind, type, id) switch
    {
        ("global", null, null) => AccessScope.Global,
        ("branch", null, { } branch) => AccessScope.Branch(branch),
        ("warehouse", null, { } warehouse) => AccessScope.Warehouse(warehouse),
        ("resource", { } resourceType, { } resource) => AccessScope.Resource(resourceType, resource),
        _ => null,
    };

    /// <summary>Delegation: only Global covers other scopes; otherwise a scope covers only itself.</summary>
    public static bool Covers(this AccessScope scope, AccessScope other) => scope is AccessScope.GlobalScope || scope == other;

    /// <summary>Total order used to keep effective grants deterministic (Global, Branch, Warehouse, Resource).</summary>
    public static string SortKey(this AccessScope scope) => scope switch
    {
        AccessScope.GlobalScope => "0",
        AccessScope.BranchScope b => "1" + b.Id,
        AccessScope.WarehouseScope w => "2" + w.Id,
        AccessScope.ResourceScope r => "3" + r.Type + ":" + r.Id,
        _ => "9",
    };
}

/// <summary>The scopes a protected resource belongs to (legacy <c>ResourceScopes</c>).</summary>
public sealed record ResourceScopes(Guid? Branch = null, Guid? Warehouse = null, (string Type, Guid Id)? Resource = null)
{
    /// <summary>Resources with no scoped placement, such as identity administration.</summary>
    public static readonly ResourceScopes GlobalOnly = new();

    public bool IsCoveredBy(AccessScope scope) => scope switch
    {
        AccessScope.GlobalScope => true,
        AccessScope.BranchScope b => Branch == b.Id,
        AccessScope.WarehouseScope w => Warehouse == w.Id,
        AccessScope.ResourceScope r => Resource is { } resource && resource.Type == r.Type && resource.Id == r.Id,
        _ => false,
    };

    /// <summary>The resource this scope describes, as a scope (for <see cref="IAccessControl"/> callers).</summary>
    public static ResourceScopes Of(AccessScope scope) => scope switch
    {
        AccessScope.GlobalScope => GlobalOnly,
        AccessScope.BranchScope b => new ResourceScopes(Branch: b.Id),
        AccessScope.WarehouseScope w => new ResourceScopes(Warehouse: w.Id),
        AccessScope.ResourceScope r => new ResourceScopes(Resource: (r.Type, r.Id)),
        _ => GlobalOnly,
    };
}

/// <summary>Scopes in which a principal may read rows for one permission; empty means no access.</summary>
public sealed record AllowedScopes(bool Global, IReadOnlyList<Guid> Branches, IReadOnlyList<Guid> Warehouses, IReadOnlyList<(string Type, Guid Id)> Resources)
{
    public static AllowedScopes From(IEnumerable<AccessScope> scopes)
    {
        var global = false;
        var branches = new SortedSet<Guid>();
        var warehouses = new SortedSet<Guid>();
        var resources = new SortedSet<(string, Guid)>();
        foreach (var scope in scopes)
        {
            switch (scope)
            {
                case AccessScope.GlobalScope: global = true; break;
                case AccessScope.BranchScope b: branches.Add(b.Id); break;
                case AccessScope.WarehouseScope w: warehouses.Add(w.Id); break;
                case AccessScope.ResourceScope r: resources.Add((r.Type, r.Id)); break;
                default: break;
            }
        }
        return new AllowedScopes(global, [.. branches], [.. warehouses], [.. resources]);
    }

    public bool IsEmpty => !Global && Branches.Count == 0 && Warehouses.Count == 0 && Resources.Count == 0;

    public bool Permits(ResourceScopes resource)
    {
        ArgumentNullException.ThrowIfNull(resource);
        return Global
            || (resource.Branch is { } branch && Branches.Contains(branch))
            || (resource.Warehouse is { } warehouse && Warehouses.Contains(warehouse))
            || (resource.Resource is { } r && Resources.Contains(r));
    }
}

/// <summary>Where an effective permission comes from.</summary>
public abstract record GrantSource
{
    private GrantSource() { }

    public sealed record Role(Guid Id, string Name) : GrantSource;

    public sealed record Direct(Guid Id) : GrantSource;
}

/// <summary>One live grant of a known, non-deprecated permission, with its own scope and lifetime.</summary>
public sealed record EffectiveGrant(PermissionEntry Permission, AccessScope Scope, GrantSource Source, DateTimeOffset? ExpiresAt);

/// <summary>The legacy delegation and dominance rules (ADR 0003). Pure functions over effective grants.</summary>
public static class Delegation
{
    /// <summary>The actor currently holds <paramref name="permission"/> at a scope covering <paramref name="scope"/>.</summary>
    public static bool Holds(IReadOnlyList<EffectiveGrant> actor, PermissionEntry permission, AccessScope scope) =>
        actor.Any(grant => grant.Permission == permission && grant.Scope.Covers(scope));

    /// <summary>
    /// The actor may confer <paramref name="permission"/> at <paramref name="scope"/> until <paramref name="until"/>
    /// (null meaning indefinitely) only while holding it through a covering grant that lasts at least as long.
    /// </summary>
    public static bool MayDelegate(IReadOnlyList<EffectiveGrant> actor, PermissionEntry permission, AccessScope scope, DateTimeOffset? until) =>
        actor.Any(grant => grant.Permission == permission && grant.Scope.Covers(scope) && (grant.ExpiresAt, until) switch
        {
            (null, _) => true,
            (not null, null) => false,
            ({ } held, { } wanted) => held >= wanted,
        });

    /// <summary>An actor dominates a target when every grant the target holds is delegable by the actor for as long.</summary>
    public static bool Dominates(IReadOnlyList<EffectiveGrant> actor, IReadOnlyList<EffectiveGrant> target) =>
        target.All(grant => MayDelegate(actor, grant.Permission, grant.Scope, grant.ExpiresAt));
}

/// <summary>Why a session ended (the <c>identity_sessions.revoked_reason</c> codes).</summary>
public enum RevocationReason
{
    Logout,
    LogoutAll,
    RevokedByUser,
    RevokedByAdmin,
    PasswordChanged,
    PasswordReset,
    AccountDisabled,
    SessionReplaced,

    /// <summary>The identity provider ended the session (OIDC back-channel logout).</summary>
    IdpLogout,

    /// <summary>The identity provider refused to refresh the session (user disabled, logged out or password changed there).</summary>
    IdpSessionEnded,
}

public static class RevocationReasons
{
    public static string Code(this RevocationReason reason) => reason switch
    {
        RevocationReason.Logout => "logout",
        RevocationReason.LogoutAll => "logout_all",
        RevocationReason.RevokedByUser => "revoked_by_user",
        RevocationReason.RevokedByAdmin => "revoked_by_admin",
        RevocationReason.PasswordChanged => "password_changed",
        RevocationReason.PasswordReset => "password_reset",
        RevocationReason.AccountDisabled => "account_disabled",
        RevocationReason.SessionReplaced => "session_replaced",
        RevocationReason.IdpLogout => "idp_logout",
        RevocationReason.IdpSessionEnded => "idp_session_ended",
        _ => throw new ArgumentOutOfRangeException(nameof(reason)),
    };
}
