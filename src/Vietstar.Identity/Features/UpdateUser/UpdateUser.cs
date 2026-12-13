using FluentValidation;
using Vietstar.Application;
using Vietstar.Database;
using Vietstar.Database.Pipeline;
using Vietstar.Identity.Access;
using Vietstar.Identity.Domain;
using Vietstar.Identity.Sessions;
using Vietstar.Identity.Views;
using Vietstar.SharedKernel;

namespace Vietstar.Identity.Features.UpdateUser;

/// <summary>Edits the email address and display name; the identity provider follows through <c>identity.user.updated</c>.</summary>
public sealed record UpdateUser(Guid UserId, long ExpectedVersion, string Email, string DisplayName) : IAppCommand<UserView>
{
    static string IAppCommand<UserView>.Name => "identity.user.update";
}

internal sealed class UpdateUserValidator : AbstractValidator<UpdateUser>
{
    public UpdateUserValidator()
    {
        RuleFor(x => x.Email).Must(static v => EmailAddress.TryParse(v, out _));
        RuleFor(x => x.DisplayName).Must(static v => DisplayName.TryParse(v, out _));
    }
}

internal sealed class UpdateUserAuthorizer(IdentityAccess access) : IRequestAuthorizer<UpdateUser>
{
    public async ValueTask AuthorizeAsync(UpdateUser request, OperationContext context, CancellationToken cancellationToken)
    {
        var (principal, grants) = await access.ActorAsync(context, cancellationToken).ConfigureAwait(false);
        IdentityAccess.Require(grants, Permissions.UsersUpdate, AccessScope.Global);
        await access.RequireDominatesAsync(principal, grants, request.UserId, cancellationToken).ConfigureAwait(false);
    }
}

internal sealed class UpdateUserHandler(DatabaseSession session, AuditLog audit, IRequestContext requestContext, IClock clock)
    : Mediator.ICommandHandler<UpdateUser, UserView>
{
    public async ValueTask<UserView> Handle(UpdateUser command, CancellationToken cancellationToken)
    {
        string oldEmail;
        await using (var current = session.Sql("SELECT email, version FROM identity_users WHERE id = $1 FOR UPDATE").With(command.UserId))
        await using (var reader = await current.ExecuteReaderAsync(cancellationToken).ConfigureAwait(false))
        {
            if (!await reader.ReadAsync(cancellationToken).ConfigureAwait(false))
            {
                throw new VietstarException(ErrorCode.NotFound);
            }
            if (reader.GetInt64(1) != command.ExpectedVersion)
            {
                throw new VietstarException(ErrorCode.ConcurrencyConflict);
            }
            oldEmail = reader.GetString(0);
        }
        var email = EmailAddress.Parse(command.Email).Value;
        await Rules.ConflictOnUniqueAsync(async () =>
        {
            await using var update = session.Sql("""
                UPDATE identity_users SET email = $2, display_name = $3, version = version + 1, updated_at = clock_timestamp()
                WHERE id = $1
                """).With(command.UserId).With(email).With(DisplayName.Parse(command.DisplayName).Value);
            return await update.ExecuteNonQueryAsync(cancellationToken).ConfigureAwait(false);
        }).ConfigureAwait(false);
        if (!string.Equals(oldEmail, email, StringComparison.Ordinal))
        {
            // Legacy links (activation, reset) were addressed to the old mailbox; they must not stay usable.
            await using var consume = session.Sql(
                "UPDATE identity_password_tokens SET consumed_at = clock_timestamp() WHERE user_id = $1 AND consumed_at IS NULL").With(command.UserId);
            await consume.ExecuteNonQueryAsync(cancellationToken).ConfigureAwait(false);
        }
        await audit.AppendAsync("identity.user.updated", "identity.user", command.UserId, cancellationToken).ConfigureAwait(false);
        var user = await IdentityViews.RequireUserAsync(session, command.UserId, cancellationToken).ConfigureAwait(false);
        IdentityEvents.Record(session, requestContext, clock, IdentityEvents.UserUpdated, user.Id, user.Version);
        return user;
    }
}
