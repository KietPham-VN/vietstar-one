using Grpc.Core;
using Mediator;
using Vietstar.Identity.Features.AssignRole;
using Vietstar.Identity.Features.CreateRole;
using Vietstar.Identity.Features.DeleteRole;
using Vietstar.Identity.Features.GetRole;
using Vietstar.Identity.Features.ListRoleAssignments;
using Vietstar.Identity.Features.ListRoles;
using Vietstar.Identity.Features.RemoveRoleAssignment;
using Vietstar.Identity.Features.UpdateRole;
using Vietstar.Identity.V1;

namespace Vietstar.Transport.Grpc.Identity;

public sealed class RoleGrpcService(CallerAuthenticator auth, ISender sender) : RoleService.RoleServiceBase
{
    public override async Task<ListRolesResponse> ListRoles(ListRolesRequest request, ServerCallContext context)
    {
        await auth.CallerAsync(context, Csrf.Required).ConfigureAwait(false);
        var roles = await sender.Send(new ListRoles(), context.CancellationToken).ConfigureAwait(false);
        var response = new ListRolesResponse();
        response.Roles.AddRange(roles.Select(IdentityProto.Role));
        return response;
    }

    public override async Task<GetRoleResponse> GetRole(GetRoleRequest request, ServerCallContext context)
    {
        await auth.CallerAsync(context, Csrf.Required).ConfigureAwait(false);
        var role = await sender.Send(new GetRole(Conversions.Uuid(request.RoleId)), context.CancellationToken).ConfigureAwait(false);
        return new GetRoleResponse { Role = IdentityProto.Role(role) };
    }

    public override async Task<CreateRoleResponse> CreateRole(CreateRoleRequest request, ServerCallContext context)
    {
        await auth.CallerAsync(context, Csrf.Required).ConfigureAwait(false);
        var role = await sender.Send(
            new CreateRole(request.Name, request.Description, [.. request.PermissionCodes], Conversions.NonEmpty(request.IdempotencyKey)),
            context.CancellationToken).ConfigureAwait(false);
        return new CreateRoleResponse { Role = IdentityProto.Role(role) };
    }

    public override async Task<UpdateRoleResponse> UpdateRole(UpdateRoleRequest request, ServerCallContext context)
    {
        await auth.CallerAsync(context, Csrf.Required).ConfigureAwait(false);
        var role = await sender.Send(
            new UpdateRole(Conversions.Uuid(request.RoleId), request.ExpectedVersion, request.Name, request.Description, [.. request.PermissionCodes]),
            context.CancellationToken).ConfigureAwait(false);
        return new UpdateRoleResponse { Role = IdentityProto.Role(role) };
    }

    public override async Task<DeleteRoleResponse> DeleteRole(DeleteRoleRequest request, ServerCallContext context)
    {
        await auth.CallerAsync(context, Csrf.Required).ConfigureAwait(false);
        await sender.Send(new DeleteRole(Conversions.Uuid(request.RoleId), request.ExpectedVersion), context.CancellationToken).ConfigureAwait(false);
        return new DeleteRoleResponse();
    }

    public override async Task<ListRoleAssignmentsResponse> ListRoleAssignments(ListRoleAssignmentsRequest request, ServerCallContext context)
    {
        await auth.CallerAsync(context, Csrf.Required).ConfigureAwait(false);
        var assignments = await sender.Send(new ListRoleAssignments(Conversions.Uuid(request.UserId)), context.CancellationToken).ConfigureAwait(false);
        var response = new ListRoleAssignmentsResponse();
        response.Assignments.AddRange(assignments.Select(IdentityProto.Assignment));
        return response;
    }

    public override async Task<AssignRoleResponse> AssignRole(AssignRoleRequest request, ServerCallContext context)
    {
        await auth.CallerAsync(context, Csrf.Required).ConfigureAwait(false);
        var assignment = await sender.Send(
            new AssignRole(Conversions.Uuid(request.UserId), Conversions.Uuid(request.RoleId), IdentityProto.ParseScope(request.Scope),
                Conversions.FromTimestamp(request.ExpiresAt)),
            context.CancellationToken).ConfigureAwait(false);
        return new AssignRoleResponse { Assignment = IdentityProto.Assignment(assignment) };
    }

    public override async Task<RemoveRoleAssignmentResponse> RemoveRoleAssignment(RemoveRoleAssignmentRequest request, ServerCallContext context)
    {
        await auth.CallerAsync(context, Csrf.Required).ConfigureAwait(false);
        await sender.Send(new RemoveRoleAssignment(Conversions.Uuid(request.AssignmentId)), context.CancellationToken).ConfigureAwait(false);
        return new RemoveRoleAssignmentResponse();
    }
}
