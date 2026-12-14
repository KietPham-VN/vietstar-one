using FluentValidation;
using Vietstar.Application;
using Vietstar.Database;
using Vietstar.Database.Pipeline;
using Vietstar.Identity.Access;
using Vietstar.Identity.Domain;
using Vietstar.Identity.Features.CompleteOidcLogin;
using Vietstar.Identity.Sessions;
using Vietstar.Identity.Views;
using Vietstar.SharedKernel;

namespace Vietstar.Identity.Features.BootstrapAdministrator;

/// <summary>Created the account, or found that an active global administrator already exists (nothing changed).</summary>
public sealed record BootstrapOutcome(Guid? CreatedUserId)
{
    public bool AlreadyBootstrapped => CreatedUserId is null;
}

/// <summary>
/// Creates the first administrator: an active business account with a permanent global Administrator assignment.
/// Its Keycloak account follows from <c>identity.user.created</c> (set-password and verify-email link). Does
/// nothing while an active global administrator exists; an advisory lock makes concurrent runs create at most one.
/// </summary>
public sealed record BootstrapAdministrator(string Username, string Email, string DisplayName) : IAppCommand<BootstrapOutcome>
{
    static string IAppCommand<BootstrapOutcome>.Name => "identity.admin.bootstrap";
}

internal sealed class BootstrapAdministratorValidator : AbstractValidator<BootstrapAdministrator>
{
    public BootstrapAdministratorValidator()
    {
        RuleFor(x => x.Username).Must(static v => Username.TryParse(v, out _));
        RuleFor(x => x.Email).Must(static v => EmailAddress.TryParse(v, out _));
        RuleFor(x => x.DisplayName).Must(static v => DisplayName.TryParse(v, out _));
    }
}

internal sealed class BootstrapAdministratorAuthorizer : IRequestAuthorizer<BootstrapAdministrator>
{
    public ValueTask AuthorizeAsync(BootstrapAdministrator request, OperationContext context, CancellationToken cancellationToken)
    {
        IdentityServices.RequireMaintenance(context);
        return ValueTask.CompletedTask;
    }
}

internal sealed class BootstrapAdministratorHandler(DatabaseSession session, IdentityAccess access, AuditLog audit, IRequestContext requestContext, IClock clock)
    : Mediator.ICommandHandler<BootstrapAdministrator, BootstrapOutcome>
{
    public async ValueTask<BootstrapOutcome> Handle(BootstrapAdministrator command, CancellationToken cancellationToken)
    {
        await using (var advisory = session.Sql("SELECT pg_advisory_xact_lock(hashtextextended('vietstar.identity.bootstrap', 0))"))
        {
            await advisory.ExecuteNonQueryAsync(cancellationToken).ConfigureAwait(false);
        }
        var role = await access.LockAdministratorRoleAsync(cancellationToken).ConfigureAwait(false);
        if (await Administrators.CountAsync(session, role, cancellationToken).ConfigureAwait(false) > 0)
        {
            return new BootstrapOutcome(null);
        }
        var id = UuidV7.New();
        await Rules.ConflictOnUniqueAsync(async () =>
        {
            await using var insert = session.Sql("""
                INSERT INTO identity_users (id, username, email, display_name, status, version, created_at, updated_at)
                VALUES ($1, $2, $3, $4, 'active', 1, clock_timestamp(), clock_timestamp())
                """).With(id).With(Username.Parse(command.Username).Value).With(EmailAddress.Parse(command.Email).Value)
                .With(DisplayName.Parse(command.DisplayName).Value);
            return await insert.ExecuteNonQueryAsync(cancellationToken).ConfigureAwait(false);
        }).ConfigureAwait(false);
        await Administrators.AssignAsync(session, id, role, cancellationToken).ConfigureAwait(false);
        await audit.AppendAsync("identity.admin.bootstrapped", "identity.user", id, null, cancellationToken).ConfigureAwait(false);
        IdentityEvents.Record(session, requestContext, clock, IdentityEvents.UserCreated, id, 1);
        return new BootstrapOutcome(id);
    }
}

internal static class Administrators
{
    public static async Task<long> CountAsync(DatabaseSession session, Guid role, CancellationToken cancellationToken)
    {
        await using var count = session.Sql("""
            SELECT count(DISTINCT u.id) FROM identity_users u
            JOIN identity_role_assignments a ON a.user_id = u.id
            WHERE a.role_id = $1 AND a.revoked_at IS NULL AND a.expires_at IS NULL AND a.scope_kind = 'global' AND u.status = 'active'
            """).With(role);
        return (long)(await count.ExecuteScalarAsync(cancellationToken).ConfigureAwait(false))!;
    }

    public static async Task AssignAsync(DatabaseSession session, Guid user, Guid role, CancellationToken cancellationToken)
    {
        await using var assign = session.Sql("""
            INSERT INTO identity_role_assignments (id, user_id, role_id, scope_kind, granted_at)
            VALUES ($1, $2, $3, 'global', clock_timestamp())
            ON CONFLICT DO NOTHING
            """).With(UuidV7.New()).With(user).With(role);
        await assign.ExecuteNonQueryAsync(cancellationToken).ConfigureAwait(false);
    }
}
