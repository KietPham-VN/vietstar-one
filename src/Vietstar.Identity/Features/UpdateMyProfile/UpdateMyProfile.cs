using FluentValidation;
using Microsoft.EntityFrameworkCore;
using Vietstar.Application;
using Vietstar.Database;
using Vietstar.Database.Persistence;
using Vietstar.Database.Pipeline;
using Vietstar.Identity.Access;
using Vietstar.Identity.Domain;
using Vietstar.Identity.Persistence;
using Vietstar.Identity.Sessions;
using Vietstar.Identity.Views;
using Vietstar.SharedKernel;

namespace Vietstar.Identity.Features.UpdateMyProfile;

/// <summary>
/// Changes the caller's own display name. Every signed-in user may; no permission is involved. The email address is not
/// part of it: an unverified change would let whoever holds a session take the account over through a password reset,
/// so it stays with the administrators (<c>UpdateUser</c>) until a verified change through the identity provider exists.
/// The identity provider follows through <c>identity.user.updated</c>.
/// </summary>
public sealed record UpdateMyProfile(long ExpectedVersion, string DisplayName) : IAppCommand<UserView>
{
    static string IAppCommand<UserView>.Name => "identity.profile.update";
}

internal sealed class UpdateMyProfileValidator : AbstractValidator<UpdateMyProfile>
{
    public UpdateMyProfileValidator() => RuleFor(x => x.DisplayName).Must(static v => DisplayName.TryParse(v, out _));
}

internal sealed class UpdateMyProfileAuthorizer(IdentityAccess access) : IRequestAuthorizer<UpdateMyProfile>
{
    // No share lock: the handler locks the account row for update, which a share lock here would have to be upgraded to.
    public async ValueTask AuthorizeAsync(UpdateMyProfile request, OperationContext context, CancellationToken cancellationToken) =>
        await access.RequireSelfAsync(context, GrantLock.None, cancellationToken).ConfigureAwait(false);
}

internal sealed class UpdateMyProfileHandler(DatabaseSession session, AuditLog audit, IRequestContext requestContext, IClock clock)
    : Mediator.ICommandHandler<UpdateMyProfile, UserView>
{
    public async ValueTask<UserView> Handle(UpdateMyProfile command, CancellationToken cancellationToken)
    {
        var self = Principal.FromContext(requestContext.Current).UserId;
        if (await Accounts.LockAsync(session, self, command.ExpectedVersion, cancellationToken).ConfigureAwait(false) == "disabled")
        {
            throw new VietstarException(ErrorCode.Unauthenticated);
        }
        var displayName = DisplayName.Parse(command.DisplayName).Value;
        await session.Db<IdentityDbContext>().Set<UserRow>()
            .Where(u => u.Id == self)
            .ExecuteUpdateAsync(set => set
                .SetProperty(u => u.DisplayName, displayName)
                .SetProperty(u => u.Version, u => u.Version + 1)
                .SetProperty(u => u.UpdatedAt, _ => PostgresFunctions.ClockTimestamp()), cancellationToken).ConfigureAwait(false);
        await audit.AppendAsync("identity.user.updated", "identity.user", self, cancellationToken).ConfigureAwait(false);
        var user = await IdentityViews.RequireUserAsync(session, self, cancellationToken).ConfigureAwait(false);
        IdentityEvents.Record(session, requestContext, clock, IdentityEvents.UserUpdated, user.Id, user.Version);
        return user;
    }
}
