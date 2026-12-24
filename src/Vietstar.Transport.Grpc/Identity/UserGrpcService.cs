using Grpc.Core;
using Mediator;
using Vietstar.Identity.Features.CreateUser;
using Vietstar.Identity.Features.GetUser;
using Vietstar.Identity.Features.ListUsers;
using Vietstar.Identity.Features.SetUserEnabled;
using Vietstar.Identity.Features.UpdateUser;
using Vietstar.Identity.V1;

namespace Vietstar.Transport.Grpc.Identity;

public sealed class UserGrpcService(CallerAuthenticator auth, ISender sender) : UserService.UserServiceBase
{
    public override async Task<ListUsersResponse> ListUsers(ListUsersRequest request, ServerCallContext context)
    {
        await auth.CallerAsync(context, Csrf.Required).ConfigureAwait(false);
        var page = await sender.Send(
            new ListUsers(
                Conversions.PageSize(request.PageSize), request.PageToken, request.Search, IdentityProto.StatusFilter(request.Status), request.Sort),
            context.CancellationToken).ConfigureAwait(false);
        var response = new ListUsersResponse { NextPageToken = page.NextPageToken ?? string.Empty };
        response.Users.AddRange(page.Rows.Select(IdentityProto.User));
        return response;
    }

    public override async Task<GetUserResponse> GetUser(GetUserRequest request, ServerCallContext context)
    {
        await auth.CallerAsync(context, Csrf.Required).ConfigureAwait(false);
        var user = await sender.Send(new GetUser(Conversions.Uuid(request.UserId)), context.CancellationToken).ConfigureAwait(false);
        return new GetUserResponse { User = IdentityProto.User(user) };
    }

    public override async Task<CreateUserResponse> CreateUser(CreateUserRequest request, ServerCallContext context)
    {
        await auth.CallerAsync(context, Csrf.Required).ConfigureAwait(false);
        var user = await sender.Send(
            new CreateUser(request.Username, request.Email, request.DisplayName, Conversions.NonEmpty(request.IdempotencyKey)), context.CancellationToken).ConfigureAwait(false);
        return new CreateUserResponse { User = IdentityProto.User(user) };
    }

    public override async Task<UpdateUserResponse> UpdateUser(UpdateUserRequest request, ServerCallContext context)
    {
        await auth.CallerAsync(context, Csrf.Required).ConfigureAwait(false);
        var user = await sender.Send(
            new UpdateUser(Conversions.Uuid(request.UserId), request.ExpectedVersion, request.Email, request.DisplayName), context.CancellationToken).ConfigureAwait(false);
        return new UpdateUserResponse { User = IdentityProto.User(user) };
    }

    public override async Task<DisableUserResponse> DisableUser(DisableUserRequest request, ServerCallContext context)
    {
        await auth.CallerAsync(context, Csrf.Required).ConfigureAwait(false);
        var user = await sender.Send(new SetUserEnabled(Conversions.Uuid(request.UserId), request.ExpectedVersion, Enabled: false), context.CancellationToken)
            .ConfigureAwait(false);
        return new DisableUserResponse { User = IdentityProto.User(user) };
    }

    public override async Task<EnableUserResponse> EnableUser(EnableUserRequest request, ServerCallContext context)
    {
        await auth.CallerAsync(context, Csrf.Required).ConfigureAwait(false);
        var user = await sender.Send(new SetUserEnabled(Conversions.Uuid(request.UserId), request.ExpectedVersion, Enabled: true), context.CancellationToken)
            .ConfigureAwait(false);
        return new EnableUserResponse { User = IdentityProto.User(user) };
    }
}
