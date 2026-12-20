using FluentValidation;
using Mediator;
using Vietstar.Application;
using Vietstar.Catalog.Domain;
using Vietstar.Catalog.Persistence;
using Vietstar.Catalog.Views;
using Vietstar.Database;
using Vietstar.SharedKernel;

namespace Vietstar.Catalog.Features.ListLeads;

/// <summary>Live website leads, newest first (staff). <see cref="Contacted"/> filters on whether someone has called back.</summary>
public sealed record ListLeads(int PageSize, string? PageToken = null, ZaloStatus? Zalo = null, bool? Contacted = null)
    : IAppQuery<LeadPage>
{
    static string IAppQuery<LeadPage>.Name => "catalog.lead.list";
}

internal sealed class ListLeadsValidator : AbstractValidator<ListLeads>
{
    public ListLeadsValidator()
    {
        RuleFor(x => x.PageSize).InclusiveBetween(1, LeadStore.MaxPageSize);
        RuleFor(x => x.Zalo).IsInEnum();
    }
}

internal sealed class ListLeadsAuthorizer(IAccessControl access) : IRequestAuthorizer<ListLeads>
{
    public ValueTask AuthorizeAsync(ListLeads request, OperationContext context, CancellationToken cancellationToken) =>
        CatalogAccess.RequireAsync(access, context, CatalogPermissions.LeadsRead, GrantLock.None, cancellationToken);
}

internal sealed class ListLeadsHandler(DatabaseSession session, IClock clock) : IQueryHandler<ListLeads, LeadPage>
{
    public async ValueTask<LeadPage> Handle(ListLeads query, CancellationToken cancellationToken) =>
        await LeadStore.ListAsync(session, query.Zalo, query.Contacted, query.PageSize, query.PageToken, clock.UtcNow, cancellationToken)
            .ConfigureAwait(false);
}
