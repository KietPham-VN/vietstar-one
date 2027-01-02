using FluentValidation;
using Mediator;
using Vietstar.Application;
using Vietstar.Catalog.Domain;
using Vietstar.Catalog.Persistence;
using Vietstar.Catalog.Views;
using Vietstar.Database;
using Vietstar.Database.Pipeline;
using Vietstar.SharedKernel;

namespace Vietstar.Catalog.Features.UpdateLead;

/// <summary>
/// Records what a staff member found: whether the number has a Zalo account, and whether someone has contacted the
/// visitor. Each mark keeps who set it and when; setting a mark to the value it already has changes nothing of it.
/// A command that changes neither mark leaves the lead and its version as they are, and is still audited.
/// </summary>
public sealed record UpdateLead(Guid Id, long ExpectedVersion, ZaloStatus Zalo, bool Contacted) : IAppCommand<LeadView>
{
    static string IAppCommand<LeadView>.Name => "catalog.lead.update";
}

internal sealed class UpdateLeadValidator : AbstractValidator<UpdateLead>
{
    public UpdateLeadValidator()
    {
        RuleFor(x => x.Id).NotEmpty();
        RuleFor(x => x.ExpectedVersion).GreaterThanOrEqualTo(1);
        RuleFor(x => x.Zalo).IsInEnum();
    }
}

internal sealed class UpdateLeadAuthorizer(IAccessControl access) : IRequestAuthorizer<UpdateLead>
{
    public ValueTask AuthorizeAsync(UpdateLead request, OperationContext context, CancellationToken cancellationToken) =>
        CatalogAccess.RequireAsync(access, context, CatalogPermissions.LeadsManage, GrantLock.Shared, cancellationToken);
}

internal sealed class UpdateLeadHandler(DatabaseSession session, AuditLog audit, IRequestContext request, IClock clock)
    : ICommandHandler<UpdateLead, LeadView>
{
    public async ValueTask<LeadView> Handle(UpdateLead command, CancellationToken cancellationToken)
    {
        var actor = CatalogAccess.Staff(request.Current);
        var now = clock.UtcNow;
        await LeadStore.LockAsync(session, command.Id, command.ExpectedVersion, now, cancellationToken).ConfigureAwait(false);
        await using (var update = session.Sql(
            """
            UPDATE catalog_leads SET
                zalo_checked_at = CASE WHEN $2 = 'unchecked' THEN NULL WHEN zalo_status = $2 THEN zalo_checked_at ELSE $4 END,
                zalo_checked_by = CASE WHEN $2 = 'unchecked' THEN NULL WHEN zalo_status = $2 THEN zalo_checked_by ELSE $5 END,
                zalo_status = $2,
                contacted_at = CASE WHEN NOT $3 THEN NULL WHEN contacted_at IS NOT NULL THEN contacted_at ELSE $4 END,
                contacted_by = CASE WHEN NOT $3 THEN NULL WHEN contacted_at IS NOT NULL THEN contacted_by ELSE $5 END,
                version = version + 1,
                updated_at = $4
            WHERE id = $1 AND (zalo_status <> $2 OR (contacted_at IS NOT NULL) <> $3)
            """))
        {
            update.Parameters.AddWithValue(command.Id);
            update.Parameters.AddWithValue(command.Zalo.Code());
            update.Parameters.AddWithValue(command.Contacted);
            update.Parameters.AddWithValue(now);
            update.Parameters.AddWithValue(actor);
            await update.ExecuteNonQueryAsync(cancellationToken).ConfigureAwait(false);
        }
        await audit.AppendAsync(CatalogEvents.AuditLeadUpdated, CatalogEvents.LeadResourceType, command.Id, cancellationToken).ConfigureAwait(false);
        return await LeadStore.ReloadAsync(session, command.Id, cancellationToken).ConfigureAwait(false);
    }
}
