using FluentValidation;
using Vietstar.Application;
using Vietstar.Database;
using Vietstar.Database.Pipeline;
using Vietstar.Identity.Access;
using Vietstar.Identity.Domain;
using Vietstar.Identity.Sessions;
using Vietstar.Identity.Views;
using Vietstar.SharedKernel;

namespace Vietstar.Identity.Features.CreateUser;

/// <summary>
/// Creates a business account in <c>pending_activation</c>. The identity-provider account is provisioned from the
/// <c>identity.user.created</c> event, which also sends the set-password and verify-email link.
/// </summary>
public sealed record CreateUser(string Username, string Email, string DisplayName, string? IdempotencyKey = null)
    : IAppCommand<UserView>, IIdempotentCommand
{
    static string IAppCommand<UserView>.Name => "identity.user.create";

    string? IIdempotentCommand.IdempotencyKey => string.IsNullOrEmpty(IdempotencyKey) ? null : IdempotencyKey;

    public byte[] CanonicalRequest() =>
        CanonicalJson.Array()
            .Text(Domain.Username.Parse(Username).Value)
            .Text(EmailAddress.Parse(Email).Value)
            .Text(Domain.DisplayName.Parse(DisplayName).Value)
            .EndArray().ToUtf8Bytes();
}

internal sealed class CreateUserValidator : AbstractValidator<CreateUser>
{
    public CreateUserValidator()
    {
        RuleFor(x => x.Username).Must(static v => Username.TryParse(v, out _));
        RuleFor(x => x.Email).Must(static v => EmailAddress.TryParse(v, out _));
        RuleFor(x => x.DisplayName).Must(static v => DisplayName.TryParse(v, out _));
    }
}

internal sealed class CreateUserAuthorizer(IdentityAccess access) : IRequestAuthorizer<CreateUser>
{
    public async ValueTask AuthorizeAsync(CreateUser request, OperationContext context, CancellationToken cancellationToken)
    {
        var (_, grants) = await access.ActorAsync(context, cancellationToken).ConfigureAwait(false);
        IdentityAccess.Require(grants, Permissions.UsersCreate, AccessScope.Global);
    }
}

internal sealed class CreateUserHandler(DatabaseSession session, AuditLog audit, IRequestContext requestContext, IClock clock)
    : Mediator.ICommandHandler<CreateUser, UserView>
{
    public async ValueTask<UserView> Handle(CreateUser command, CancellationToken cancellationToken)
    {
        var id = UuidV7.New();
        await Rules.ConflictOnUniqueAsync(async () =>
        {
            await using var insert = session.Sql("""
                INSERT INTO identity_users (id, username, email, display_name, status, version, created_at, updated_at)
                VALUES ($1, $2, $3, $4, 'pending_activation', 1, clock_timestamp(), clock_timestamp())
                """)
                .With(id).With(Username.Parse(command.Username).Value).With(EmailAddress.Parse(command.Email).Value)
                .With(DisplayName.Parse(command.DisplayName).Value);
            return await insert.ExecuteNonQueryAsync(cancellationToken).ConfigureAwait(false);
        }).ConfigureAwait(false);
        await audit.AppendAsync("identity.user.created", "identity.user", id, cancellationToken).ConfigureAwait(false);
        IdentityEvents.Record(session, requestContext, clock, IdentityEvents.UserCreated, id, 1);
        return await IdentityViews.RequireUserAsync(session, id, cancellationToken).ConfigureAwait(false);
    }
}
