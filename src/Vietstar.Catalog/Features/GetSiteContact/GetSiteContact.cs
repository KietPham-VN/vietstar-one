using Mediator;
using Microsoft.EntityFrameworkCore;
using Vietstar.Application;
using Vietstar.Catalog.Persistence;
using Vietstar.Catalog.Views;
using Vietstar.Database;

namespace Vietstar.Catalog.Features.GetSiteContact;

/// <summary>The public contact details; empty fields and version 0 before they are first saved.</summary>
public sealed record GetSiteContact : IAppQuery<SiteContactView>
{
    static string IAppQuery<SiteContactView>.Name => "catalog.site.get";
}

internal sealed class GetSiteContactAuthorizer : AllowAnonymous<GetSiteContact>;

internal sealed class GetSiteContactHandler(DatabaseSession session) : IQueryHandler<GetSiteContact, SiteContactView>
{
    public async ValueTask<SiteContactView> Handle(GetSiteContact query, CancellationToken cancellationToken) =>
        await SiteContactStore.LoadAsync(session, cancellationToken).ConfigureAwait(false);
}

internal static class SiteContactStore
{
    public static async Task<SiteContactView> LoadAsync(DatabaseSession session, CancellationToken cancellationToken)
    {
        var row = await session.Db<CatalogDbContext>().Set<SiteSettingsRow>().AsNoTracking()
            .Where(s => s.Id == 1).FirstOrDefaultAsync(cancellationToken).ConfigureAwait(false);
        return row is null
            ? SiteContactView.Empty
            : new SiteContactView(
                row.CompanyName, row.Phone, row.Email, row.Address, row.BusinessHours, row.MapUrl, row.ZaloPhone, row.Version,
                row.UpdatedAt.ToUniversalTime());
    }
}
