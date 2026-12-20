using FluentValidation;
using Mediator;
using Vietstar.Application;
using Vietstar.Catalog.Domain;
using Vietstar.Catalog.Persistence;
using Vietstar.Database;
using Vietstar.Database.Pipeline;
using Vietstar.SharedKernel;

namespace Vietstar.Catalog.Features.EraseLead;

/// <summary>
/// Deletes a lead before it expires: the visitor asked for it or withdrew their consent, or it is spam or a mistake.
/// The row is deleted outright; the audit record keeps the lead's ID and the reason code, nothing the visitor typed.
/// </summary>
public sealed record EraseLead(Guid Id, long ExpectedVersion, LeadErasureReason Reason) : IAppCommand<LeadErased>
{
    static string IAppCommand<LeadErased>.Name => "catalog.lead.erase";
}

public sealed record LeadErased(Guid Id);

internal sealed class EraseLeadValidator : AbstractValidator<EraseLead>
{
    public EraseLeadValidator()
    {
        RuleFor(x => x.Id).NotEmpty();
        RuleFor(x => x.ExpectedVersion).GreaterThanOrEqualTo(1);
        RuleFor(x => x.Reason).IsInEnum();
    }
}

internal sealed class EraseLeadAuthorizer(IAccessControl access) : IRequestAuthorizer<EraseLead>
{
    public ValueTask AuthorizeAsync(EraseLead request, OperationContext context, CancellationToken cancellationToken) =>
        CatalogAccess.RequireAsync(access, context, CatalogPermissions.LeadsDelete, GrantLock.Shared, cancellationToken);
}

internal sealed class EraseLeadHandler(DatabaseSession session, AuditLog audit, IClock clock) : ICommandHandler<EraseLead, LeadErased>
{
    public async ValueTask<LeadErased> Handle(EraseLead command, CancellationToken cancellationToken)
    {
        await LeadStore.LockAsync(session, command.Id, command.ExpectedVersion, clock.UtcNow, cancellationToken).ConfigureAwait(false);
        await using (var delete = session.Sql("DELETE FROM catalog_leads WHERE id = $1"))
        {
            delete.Parameters.AddWithValue(command.Id);
            await delete.ExecuteNonQueryAsync(cancellationToken).ConfigureAwait(false);
        }
        await audit.AppendAsync(
            new AuditEntry(CatalogEvents.AuditLeadErased, CatalogEvents.LeadResourceType, command.Id) { ReasonCode = command.Reason.Code() },
            cancellationToken).ConfigureAwait(false);
        return new LeadErased(command.Id);
    }
}
