using Grpc.Core;
using Microsoft.AspNetCore.Routing;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Vietstar.Application;
using Vietstar.Identity.Domain;
using Vietstar.Identity.V1;
using Vietstar.Identity.Views;
using GrantSource = Vietstar.Identity.Domain.GrantSource;
using UserStatus = Vietstar.Identity.Domain.UserStatus;
using V1 = Vietstar.Identity.V1;

namespace Vietstar.Transport.Grpc.Identity;

/// <summary>Protobuf conversions shared by the identity services (legacy <c>transport-grpc/src/identity/mod.rs</c>).</summary>
internal static class IdentityProto
{
    public static User User(UserView view) => new()
    {
        Id = view.Id.ToString(),
        Username = view.Username,
        Email = view.Email,
        DisplayName = view.DisplayName,
        Status = view.Status switch
        {
            UserStatus.PendingActivation => V1.UserStatus.PendingActivation,
            UserStatus.Active => V1.UserStatus.Active,
            UserStatus.Disabled => V1.UserStatus.Disabled,
            _ => V1.UserStatus.Unspecified,
        },
        Version = view.Version,
        CreatedAt = Conversions.ToTimestamp(view.CreatedAt),
        UpdatedAt = Conversions.ToTimestamp(view.UpdatedAt),
    };

    public static string StatusFilter(V1.UserStatus status) => status switch
    {
        V1.UserStatus.Unspecified => string.Empty,
        V1.UserStatus.PendingActivation => "pending_activation",
        V1.UserStatus.Active => "active",
        V1.UserStatus.Disabled => "disabled",
        _ => throw GrpcErrors.Invalid(),
    };

    public static Scope Scope(AccessScope scope) => scope switch
    {
        AccessScope.BranchScope b => new Scope { Kind = ScopeKind.Branch, ResourceId = b.Id.ToString() },
        AccessScope.WarehouseScope w => new Scope { Kind = ScopeKind.Warehouse, ResourceId = w.Id.ToString() },
        AccessScope.ResourceScope r => new Scope { Kind = ScopeKind.Resource, ResourceId = r.Id.ToString(), ResourceType = r.Type },
        _ => new Scope { Kind = ScopeKind.Global },
    };

    public static AccessScope ParseScope(Scope? value)
    {
        if (value is null)
        {
            throw GrpcErrors.Invalid();
        }
        return value.Kind switch
        {
            ScopeKind.Global when value.ResourceId.Length == 0 && value.ResourceType.Length == 0 => AccessScope.Global,
            ScopeKind.Branch when value.ResourceType.Length == 0 => AccessScope.Branch(Conversions.Uuid(value.ResourceId)),
            ScopeKind.Warehouse when value.ResourceType.Length == 0 => AccessScope.Warehouse(Conversions.Uuid(value.ResourceId)),
            ScopeKind.Resource when Scopes.IsValidResourceType(value.ResourceType) => AccessScope.Resource(value.ResourceType, Conversions.Uuid(value.ResourceId)),
            _ => throw GrpcErrors.Invalid(),
        };
    }

    public static EffectivePermission Effective(EffectiveGrant grant)
    {
        var permission = new EffectivePermission
        {
            Code = grant.Permission.Code,
            Scope = Scope(grant.Scope),
            ExpiresAt = Conversions.ToTimestamp(grant.ExpiresAt),
        };
        switch (grant.Source)
        {
            case GrantSource.Role role:
                permission.Source = V1.GrantSource.Role;
                permission.SourceId = role.Id.ToString();
                permission.SourceName = role.Name;
                break;
            case GrantSource.Direct direct:
                permission.Source = V1.GrantSource.Direct;
                permission.SourceId = direct.Id.ToString();
                break;
            default:
                break;
        }
        return permission;
    }

    public static Role Role(RoleView view)
    {
        var role = new Role { Id = view.Id.ToString(), Name = view.Name, Description = view.Description, System = view.System, Version = view.Version };
        role.PermissionCodes.AddRange(view.PermissionCodes);
        return role;
    }

    public static RoleAssignment Assignment(AssignmentView view) => new()
    {
        Id = view.Id.ToString(),
        UserId = view.UserId.ToString(),
        RoleId = view.RoleId.ToString(),
        RoleName = view.RoleName,
        Scope = Scope(view.Scope),
        GrantedAt = Conversions.ToTimestamp(view.GrantedAt),
        ExpiresAt = Conversions.ToTimestamp(view.ExpiresAt),
    };

    public static PermissionGrant Grant(GrantView view) => new()
    {
        Id = view.Id.ToString(),
        UserId = view.UserId.ToString(),
        Code = view.Code,
        Scope = Scope(view.Scope),
        GrantedAt = Conversions.ToTimestamp(view.GrantedAt),
        ExpiresAt = Conversions.ToTimestamp(view.ExpiresAt),
    };

    /// <summary>Responses that set cookies or carry secrets must never be cached.</summary>
    public static void NoStore(ServerCallContext context) => context.GetHttpContext().Response.Headers.CacheControl = "no-store";

    public static void SetCookie(ServerCallContext context, string cookie)
    {
        NoStore(context);
        context.GetHttpContext().Response.Headers.Append("set-cookie", cookie);
    }
}

public static class IdentityGrpcEndpoints
{
    public static IEndpointRouteBuilder MapIdentityGrpc(this IEndpointRouteBuilder endpoints)
    {
        endpoints.MapGrpcService<AuthGrpcService>();
        endpoints.MapGrpcService<SessionGrpcService>();
        endpoints.MapGrpcService<UserGrpcService>();
        endpoints.MapGrpcService<RoleGrpcService>();
        endpoints.MapGrpcService<PermissionGrpcService>();
        endpoints.MapGrpcService<AuditGrpcService>();
        return endpoints;
    }
}
