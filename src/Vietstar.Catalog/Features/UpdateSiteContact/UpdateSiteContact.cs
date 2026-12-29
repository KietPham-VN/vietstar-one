using FluentValidation;
using Mediator;
using Npgsql;
using NpgsqlTypes;
using Vietstar.Application;
using Vietstar.Catalog.Domain;
using Vietstar.Catalog.Features.GetSiteContact;
using Vietstar.Catalog.Views;
using Vietstar.Database;
using Vietstar.Database.Pipeline;
using Vietstar.SharedKernel;

namespace Vietstar.Catalog.Features.UpdateSiteContact;

/// <summary>What to do with the opening hours: replace whatever is stored with this week, or, without one, remove it.</summary>
public sealed record BusinessHoursChange(BusinessSchedule? Schedule);

/// <summary>
/// Saves the website's contact details. <see cref="ExpectedVersion"/> is 0 before they are first saved. Without
/// <see cref="Hours"/> a stored schedule stays, and the contact's free text is saved only where there is no schedule.
/// </summary>
public sealed record UpdateSiteContact(long ExpectedVersion, SiteContact Contact, BusinessHoursChange? Hours = null) : IAppCommand<SiteContactView>
{
    static string IAppCommand<SiteContactView>.Name => "catalog.site.update";
}

internal sealed class UpdateSiteContactValidator : AbstractValidator<UpdateSiteContact>
{
    public UpdateSiteContactValidator()
    {
        RuleFor(x => x.Contact).Must(SiteContact.IsValid);
        RuleFor(x => x.Hours).Must(static hours => hours?.Schedule is null || BusinessSchedule.IsValid(hours.Schedule));
    }
}

internal sealed class UpdateSiteContactAuthorizer(IAccessControl access) : IRequestAuthorizer<UpdateSiteContact>
{
    public ValueTask AuthorizeAsync(UpdateSiteContact request, OperationContext context, CancellationToken cancellationToken) =>
        CatalogAccess.RequireAsync(access, context, CatalogPermissions.SiteUpdate, GrantLock.Shared, cancellationToken);
}

internal sealed class UpdateSiteContactHandler(DatabaseSession session, AuditLog audit, IRequestContext request, IClock clock)
    : ICommandHandler<UpdateSiteContact, SiteContactView>
{
    public async ValueTask<SiteContactView> Handle(UpdateSiteContact command, CancellationToken cancellationToken)
    {
        var contact = SiteContact.Parse(command.Contact);
        var schedule = await ScheduleAsync(command.Hours, contact, cancellationToken).ConfigureAwait(false);
        var hours = command.Hours is null && schedule is null ? contact.BusinessHours : FittingText(schedule);
        var actor = CatalogAccess.Staff(request.Current);
        int written;
        // Version 0 creates the row; otherwise the stored version must match.
        await using (var upsert = session.Sql(
            """
            INSERT INTO catalog_site_settings (
                id, company_name, phone, email, address, business_hours, map_url, zalo_phone,
                version, updated_at, updated_by, business_schedule
            ) VALUES (1, $2, $3, $4, $5, $6, $7, $9, 1, $10, $8, $11)
            ON CONFLICT (id) DO UPDATE SET
                company_name = EXCLUDED.company_name, phone = EXCLUDED.phone, email = EXCLUDED.email,
                address = EXCLUDED.address, business_hours = EXCLUDED.business_hours,
                business_schedule = EXCLUDED.business_schedule,
                map_url = EXCLUDED.map_url, zalo_phone = EXCLUDED.zalo_phone, version = catalog_site_settings.version + 1,
                updated_at = EXCLUDED.updated_at, updated_by = EXCLUDED.updated_by
            WHERE catalog_site_settings.version = $1
            """))
        {
            upsert.Parameters.AddWithValue(command.ExpectedVersion);
            upsert.Parameters.AddWithValue(contact.CompanyName);
            upsert.Parameters.AddWithValue(contact.Phone);
            upsert.Parameters.AddWithValue(contact.Email);
            upsert.Parameters.AddWithValue(contact.Address);
            upsert.Parameters.AddWithValue(hours);
            upsert.Parameters.AddWithValue(contact.MapUrl);
            upsert.Parameters.AddWithValue(actor);
            upsert.Parameters.AddWithValue(contact.ZaloPhone);
            upsert.Parameters.AddWithValue(clock.UtcNow);
            upsert.Parameters.Add(new NpgsqlParameter
            {
                Value = schedule is null ? DBNull.Value : SiteContactStore.WriteSchedule(schedule),
                NpgsqlDbType = NpgsqlDbType.Jsonb,
            });
            written = await upsert.ExecuteNonQueryAsync(cancellationToken).ConfigureAwait(false);
        }
        var current = await SiteContactStore.LoadAsync(session, cancellationToken).ConfigureAwait(false);
        // A fresh insert must have been expected as version 0.
        if (written == 0 || (current.Version == 1 && command.ExpectedVersion != 0))
        {
            throw new VietstarException(ErrorCode.ConcurrencyConflict);
        }
        await audit.AppendAsync(CatalogEvents.AuditSiteUpdated, CatalogEvents.SiteResourceType, CatalogEvents.SiteSettingsResource, cancellationToken)
            .ConfigureAwait(false);
        return current;
    }

    /// <summary>The schedule to store: the new one, none, or the stored one when the request does not change the hours.</summary>
    private async Task<BusinessSchedule?> ScheduleAsync(BusinessHoursChange? change, SiteContact contact, CancellationToken cancellationToken)
    {
        if (change is not null)
        {
            return change.Schedule is null ? null : BusinessSchedule.Parse(change.Schedule);
        }
        var stored = await SiteContactStore.LoadAsync(session, cancellationToken).ConfigureAwait(false);
        // A client that predates the schedule sends back the text it was given. Any other text is an edit of the hours it
        // cannot make: refused like a stale version, whose remedy (reload) is the same, rather than dropped in silence.
        if (stored.BusinessSchedule is not null && contact.BusinessHours != stored.BusinessHours)
        {
            throw new VietstarException(ErrorCode.ConcurrencyConflict);
        }
        return stored.BusinessSchedule;
    }

    /// <summary>The text column beside a schedule, for the previous release; empty when the text is longer than the column.</summary>
    private static string FittingText(BusinessSchedule? schedule) =>
        schedule?.ToText() is { } text && CatalogText.Length(text) <= SiteContact.MaxBusinessHoursText ? text : string.Empty;
}
