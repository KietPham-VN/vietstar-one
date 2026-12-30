using System.Text.Json;
using System.Text.Json.Serialization;
using Mediator;
using Microsoft.EntityFrameworkCore;
using Vietstar.Application;
using Vietstar.Catalog.Domain;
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
    private static readonly JsonSerializerOptions ScheduleJson = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.SnakeCaseLower,
        Converters = { new JsonStringEnumConverter(JsonNamingPolicy.SnakeCaseLower, allowIntegerValues: false) },
        RespectNullableAnnotations = true,
        RespectRequiredConstructorParameters = true,
    };

    public static string WriteSchedule(BusinessSchedule schedule) => JsonSerializer.Serialize(schedule, ScheduleJson);

    public static async Task<SiteContactView> LoadAsync(DatabaseSession session, CancellationToken cancellationToken)
    {
        var row = await session.Db<CatalogDbContext>().Set<SiteSettingsRow>().AsNoTracking()
            .Where(s => s.Id == 1).FirstOrDefaultAsync(cancellationToken).ConfigureAwait(false);
        if (row is null)
        {
            return SiteContactView.Empty;
        }
        var schedule = row.BusinessSchedule is null ? null : JsonSerializer.Deserialize<BusinessSchedule>(row.BusinessSchedule, ScheduleJson);
        return new SiteContactView(
            row.CompanyName, row.Phone, row.Email, row.Address, schedule?.ToText() ?? row.BusinessHours, row.MapUrl, row.ZaloPhone, row.Version,
            row.UpdatedAt.ToUniversalTime(), schedule);
    }
}
