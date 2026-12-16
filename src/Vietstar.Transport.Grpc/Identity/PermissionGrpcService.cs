using Grpc.Core;
using Mediator;
using Vietstar.Identity.Features.CreatePermissionGrant;
using Vietstar.Identity.Features.GetEffectivePermissions;
using Vietstar.Identity.Features.ListPermissionGrants;
using Vietstar.Identity.Features.ListPermissions;
using Vietstar.Identity.Features.RevokePermissionGrant;
using Vietstar.Identity.V1;

namespace Vietstar.Transport.Grpc.Identity;

public sealed class PermissionGrpcService(CallerAuthenticator auth, ISender sender) : PermissionService.PermissionServiceBase
{
    public override async Task<ListPermissionsResponse> ListPermissions(ListPermissionsRequest request, ServerCallContext context)
    {
        await auth.CallerAsync(context, Csrf.Required).ConfigureAwait(false);
        var catalog = await sender.Send(new ListPermissions(), context.CancellationToken).ConfigureAwait(false);
        var response = new ListPermissionsResponse();
        response.Permissions.AddRange(catalog.Select(static p => new Permission { Code = p.Code, Description = p.Description }));
        return response;
    }

    public override async Task<ListPermissionGrantsResponse> ListPermissionGrants(ListPermissionGrantsRequest request, ServerCallContext context)
    {
        await auth.CallerAsync(context, Csrf.Required).ConfigureAwait(false);
        var grants = await sender.Send(new ListPermissionGrants(Conversions.Uuid(request.UserId)), context.CancellationToken).ConfigureAwait(false);
        var response = new ListPermissionGrantsResponse();
        response.Grants.AddRange(grants.Select(IdentityProto.Grant));
        return response;
    }

    public override async Task<GrantPermissionResponse> GrantPermission(GrantPermissionRequest request, ServerCallContext context)
    {
        await auth.CallerAsync(context, Csrf.Required).ConfigureAwait(false);
        var grant = await sender.Send(
            new CreatePermissionGrant(Conversions.Uuid(request.UserId), request.Code, IdentityProto.ParseScope(request.Scope), Conversions.FromTimestamp(request.ExpiresAt)),
            context.CancellationToken).ConfigureAwait(false);
        return new GrantPermissionResponse { Grant = IdentityProto.Grant(grant) };
    }

    public override async Task<RevokePermissionResponse> RevokePermission(RevokePermissionRequest request, ServerCallContext context)
    {
        await auth.CallerAsync(context, Csrf.Required).ConfigureAwait(false);
        await sender.Send(new RevokePermissionGrant(Conversions.Uuid(request.GrantId)), context.CancellationToken).ConfigureAwait(false);
        return new RevokePermissionResponse();
    }

    public override async Task<GetEffectivePermissionsResponse> GetEffectivePermissions(GetEffectivePermissionsRequest request, ServerCallContext context)
    {
        await auth.CallerAsync(context, Csrf.Required).ConfigureAwait(false);
        var grants = await sender.Send(new GetEffectivePermissions(Conversions.Uuid(request.UserId)), context.CancellationToken).ConfigureAwait(false);
        var response = new GetEffectivePermissionsResponse();
        response.Permissions.AddRange(grants.Select(IdentityProto.Effective));
        return response;
    }
}
