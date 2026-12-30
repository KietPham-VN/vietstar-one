using Vietstar.Catalog.Domain;
using Vietstar.Catalog.Features.GetSiteContact;
using Vietstar.Catalog.Features.UpdateSiteContact;
using Vietstar.Catalog.Tests.Support;
using Vietstar.Catalog.V1;
using Vietstar.Catalog.Views;
using Vietstar.SharedKernel;
using static Vietstar.Catalog.Tests.Support.Fixtures;
using BusinessDay = Vietstar.Catalog.Domain.BusinessDay;
using BusinessSchedule = Vietstar.Catalog.Domain.BusinessSchedule;
using GrpcStatus = Grpc.Core.StatusCode;
using OpeningInterval = Vietstar.Catalog.Domain.OpeningInterval;
using SiteContact = Vietstar.Catalog.Domain.SiteContact;

namespace Vietstar.Catalog.Tests;

/// <summary>
/// The website's opening hours: the rules of a week, what an update does to it and to the free text it replaces, and
/// what clients see that know the schedule or predate it.
/// </summary>
public sealed class BusinessHoursTests
{
    private const string Zone = "Asia/Ho_Chi_Minh";
    private const string LegacyText = "Thứ hai – Thứ bảy: 8:00 – 17:30";
    private static readonly DayOfWeek[] Weekdays =
        [DayOfWeek.Monday, DayOfWeek.Tuesday, DayOfWeek.Wednesday, DayOfWeek.Thursday, DayOfWeek.Friday, DayOfWeek.Saturday, DayOfWeek.Sunday];

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    /// <summary>A day open for <paramref name="hours"/> (<c>07:00-11:30</c>); closed without any.</summary>
    private static BusinessDay Day(DayOfWeek weekday, params string[] hours) =>
        new(weekday, hours.Length > 0, hours.Select(h => OpeningInterval.Parse(h.Split('-')[0], h.Split('-')[1])).ToList());

    private static BusinessSchedule Week(Func<DayOfWeek, string[]> hours) => new(Zone, Weekdays.Select(d => Day(d, hours(d))).ToList());

    /// <summary>The week of the issue: 07:00–17:00, split shifts on Friday and Saturday, closed on Sunday.</summary>
    private static BusinessSchedule Typical() => Week(static d => d switch
    {
        DayOfWeek.Friday or DayOfWeek.Saturday => ["07:00-11:30", "13:00-22:00"],
        DayOfWeek.Sunday => [],
        _ => ["07:00-17:00"],
    });

    private const string TypicalText = "Thứ hai – Thứ năm: 07:00–17:00\nThứ sáu – Thứ bảy: 07:00–11:30, 13:00–22:00\nChủ nhật: Nghỉ";

    private static Task<SiteContactView> ReadAsync(CatalogHost host) => host.SendAsync<SiteContactView>(new GetSiteContact(), Actor.Anonymous);

    private static Task<SiteContactView> SaveAsync(CatalogHost host, long version, SiteContact contact, BusinessHoursChange? hours = null) =>
        host.SendAsync<SiteContactView>(new UpdateSiteContact(version, contact, hours), host.Admin);

    [Fact]
    public void a_week_is_normalized_and_shown_by_runs_of_equal_days()
    {
        var typical = Typical();
        var shuffled = typical with
        {
            Days = typical.Days.Reverse().Select(d => d with { Intervals = d.Intervals.Reverse().ToList() }).ToList(),
        };
        var parsed = BusinessSchedule.Parse(shuffled);
        Assert.Equal(Weekdays, parsed.Days.Select(d => d.Weekday));
        Assert.Equal(TypicalText, parsed.ToText());

        // Closed all week is a schedule; touching intervals do not overlap; equal days apart are separate runs.
        Assert.Equal("Thứ hai – Chủ nhật: Nghỉ", BusinessSchedule.Parse(Week(static _ => [])).ToText());
        Assert.Equal("Thứ hai – Chủ nhật: 07:00–11:30, 11:30–17:00", BusinessSchedule.Parse(Week(static _ => ["07:00-11:30", "11:30-17:00"])).ToText());
        Assert.Equal(
            "Thứ hai: Nghỉ\nThứ ba – Thứ bảy: 00:00–23:59\nChủ nhật: Nghỉ",
            BusinessSchedule.Parse(Week(static d => d is DayOfWeek.Monday or DayOfWeek.Sunday ? [] : ["00:00-23:59"])).ToText());
    }

    [Fact]
    public void a_week_needs_every_day_once_and_intervals_that_do_not_overlap()
    {
        var typical = Typical();
        BusinessSchedule Monday(BusinessDay day) => typical with { Days = [day, .. typical.Days.Skip(1)] };

        Assert.True(BusinessSchedule.IsValid(typical));
        BusinessSchedule[] broken =
        [
            typical with { TimeZone = "UTC" },
            typical with { Days = typical.Days.Skip(1).ToList() },
            Monday(typical.Days[1]),
            typical with { Days = [.. typical.Days, typical.Days[0]] },
            Monday(Day(DayOfWeek.Monday, "07:00-11:30", "11:00-17:00")),
            Monday(Day(DayOfWeek.Monday, "07:00-11:30", "07:00-11:30")),
            Monday(Day(DayOfWeek.Monday, "07:00-19:00", "12:00-13:00", "20:00-21:00")),
            Monday(Day(DayOfWeek.Monday, "22:00-02:00")),
            Monday(Day(DayOfWeek.Monday, "07:00-07:00")),
            Monday(Day(DayOfWeek.Monday) with { Open = true }),
            Monday(Day(DayOfWeek.Monday, "07:00-17:00") with { Open = false }),
            Monday(Day(DayOfWeek.Monday, "01:00-02:00", "03:00-04:00", "05:00-06:00", "07:00-08:00", "09:00-10:00", "11:00-12:00", "13:00-14:00")),
        ];
        Assert.All(broken, static week => Assert.False(BusinessSchedule.IsValid(week)));
        foreach (var time in new[] { "", "7:00", "24:00", "07:60", "07:00:00", "7 giờ", " 07:00" })
        {
            Assert.Throws<VietstarException>(() => OpeningInterval.Parse(time, "23:00"));
        }
    }

    [Fact]
    public async Task a_saved_week_is_read_back_and_an_edit_of_other_fields_keeps_it()
    {
        await using var h = await CatalogHost.StartAsync();
        var contact = new SiteContact { CompanyName = "Vietstar" };
        var saved = await SaveAsync(h, 0, contact, new BusinessHoursChange(Typical()));
        var read = await ReadAsync(h);
        Assert.Equal((1L, TypicalText), (read.Version, read.BusinessHours));
        Assert.Equal(saved.BusinessHours, read.BusinessHours);
        Assert.Equal(TypicalText, read.BusinessSchedule?.ToText());

        // A client that sends the text back changes nothing about the hours, whatever else it edits.
        var edited = await SaveAsync(h, 1, contact with { Address = "TP. Hồ Chí Minh", BusinessHours = read.BusinessHours });
        Assert.Equal((2L, "TP. Hồ Chí Minh", TypicalText), (edited.Version, edited.Address, edited.BusinessSchedule?.ToText()));

        // A client that predates the schedule cannot replace or remove it with the text.
        foreach (var text in new[] { "", "8:00 – 17:30" })
        {
            Assert.Equal(ErrorCode.ConcurrencyConflict, await CodeAsync(() => SaveAsync(h, 2, contact with { BusinessHours = text })));
        }
        Assert.Equal((2L, TypicalText), ((await ReadAsync(h)).Version, (await ReadAsync(h)).BusinessHours));
        Assert.Equal(2, await h.CountAsync("SELECT count(*) FROM audit_records WHERE action = 'catalog.site.updated' AND resource_type = 'catalog.site'"));
    }

    [Fact]
    public async Task the_old_text_stays_until_it_is_replaced_and_no_hours_differ_from_a_closed_week()
    {
        await using var h = await CatalogHost.StartAsync();
        var contact = new SiteContact { CompanyName = "Vietstar", BusinessHours = LegacyText };
        await SaveAsync(h, 0, contact);
        var legacy = await SaveAsync(h, 1, contact with { Address = "TP. Hồ Chí Minh" });
        Assert.Equal((LegacyText, null), (legacy.BusinessHours, legacy.BusinessSchedule));

        var closed = await SaveAsync(h, 2, contact, new BusinessHoursChange(Week(static _ => [])));
        Assert.Equal("Thứ hai – Chủ nhật: Nghỉ", closed.BusinessHours);
        Assert.All(closed.BusinessSchedule!.Days, static day => Assert.False(day.Open));

        var cleared = await SaveAsync(h, 3, contact, new BusinessHoursChange(null));
        Assert.Equal(("", null), (cleared.BusinessHours, cleared.BusinessSchedule));
        var read = await ReadAsync(h);
        Assert.Equal((4L, "", null), (read.Version, read.BusinessHours, read.BusinessSchedule));
    }

    [Fact]
    public async Task a_refused_update_leaves_the_published_week_alone()
    {
        await using var h = await CatalogHost.StartAsync();
        var contact = new SiteContact { CompanyName = "Vietstar" };
        await SaveAsync(h, 0, contact, new BusinessHoursChange(Typical()));
        var closed = new BusinessHoursChange(Week(static _ => []));
        var overlap = new BusinessHoursChange(Week(static _ => ["07:00-11:30", "11:00-17:00"]));

        Assert.Equal(ErrorCode.InvalidInput, await CodeAsync(() => SaveAsync(h, 1, contact with { CompanyName = "Khác" }, overlap)));
        Assert.Equal(ErrorCode.ConcurrencyConflict, await CodeAsync(() => SaveAsync(h, 0, contact, closed)));
        var nobody = await h.StaffAsync("no.site", CatalogPermissions.ProductsUpdate);
        Assert.Equal(ErrorCode.PermissionDenied, await CodeAsync(() => h.SendAsync<SiteContactView>(new UpdateSiteContact(1, contact, closed), nobody)));

        var read = await ReadAsync(h);
        Assert.Equal((1L, "Vietstar", TypicalText), (read.Version, read.CompanyName, read.BusinessHours));
    }

    [Fact]
    public async Task the_text_column_holds_what_the_previous_release_shows()
    {
        await using var h = await CatalogHost.StartAsync();
        const string Text = "SELECT business_hours FROM catalog_site_settings";
        await SaveAsync(h, 0, new SiteContact(), new BusinessHoursChange(Typical()));
        Assert.Equal(TypicalText, await h.ScalarAsync<string>(Text));

        // Seven different days are longer than that release accepts back: it shows none, this one shows them all.
        var varied = Week(static d => ["01:00-02:00", "03:00-04:00", $"1{(int)d}:00-18:30"]);
        var saved = await SaveAsync(h, 1, new SiteContact(), new BusinessHoursChange(varied));
        Assert.Equal("", await h.ScalarAsync<string>(Text));
        Assert.Equal(7, saved.BusinessHours.Split('\n').Length);

        // Its own update names the text only, so the week is still there afterwards.
        await h.ScalarAsync<long>("UPDATE catalog_site_settings SET business_hours = 'x', version = version + 1 RETURNING version");
        Assert.Equal(saved.BusinessHours, (await ReadAsync(h)).BusinessHours);
    }

    [Fact]
    public async Task a_client_that_predates_the_week_may_send_back_a_text_longer_than_it_could_write()
    {
        await using var h = await CatalogHost.StartAsync();
        // The longest text a week can have: no two days alike, each with every interval it may hold.
        var longest = Week(static d => [.. Enumerable.Range(0, BusinessSchedule.MaxIntervals).Select(i => $"{(i * 3) + 2:00}:00-{(i * 3) + 3:00}:{(int)d:00}")]);
        var contact = new SiteContact { CompanyName = "Vietstar" };
        var saved = await SaveAsync(h, 0, contact, new BusinessHoursChange(longest));
        Assert.True(saved.BusinessHours.Length > 200);

        var edited = await SaveAsync(h, 1, contact with { Address = "TP. Hồ Chí Minh", BusinessHours = saved.BusinessHours });
        Assert.Equal((2L, "TP. Hồ Chí Minh", saved.BusinessHours), (edited.Version, edited.Address, edited.BusinessSchedule?.ToText()));

        // Another text is an edit it cannot make, however long; and as a text of its own it stays within the column.
        var other = contact with { BusinessHours = new string('x', 201) };
        Assert.Equal(ErrorCode.ConcurrencyConflict, await CodeAsync(() => SaveAsync(h, 2, other)));
        await SaveAsync(h, 2, contact, new BusinessHoursChange(null));
        Assert.Equal(ErrorCode.InvalidInput, await CodeAsync(() => SaveAsync(h, 3, other)));
        Assert.Equal(4, (await SaveAsync(h, 3, contact with { BusinessHours = new string('x', 200) })).Version);
    }

    [Fact]
    public async Task clients_set_keep_and_clear_the_week_over_the_transport()
    {
        await using var host = await CatalogHost.StartAsync(listen: true);
        using var channel = TransportTests.Channel(host);
        var invoker = TransportTests.Browser(channel);
        var sites = new SiteSettingsService.SiteSettingsServiceClient(invoker);
        var publicCatalog = new PublicCatalogService.PublicCatalogServiceClient(invoker);
        var admin = TransportTests.Session(TransportTests.Token(host, host.Admin));
        async Task<V1.SiteContact> SendAsync(UpdateSiteContactRequest request) =>
            (await sites.UpdateSiteContactAsync(request, admin, cancellationToken: Ct)).Contact;
        async Task<V1.SiteContact> PublicAsync() => (await publicCatalog.GetSiteContactAsync(new GetSiteContactRequest(), cancellationToken: Ct)).Contact;

        Assert.Null((await PublicAsync()).BusinessSchedule);
        var week = new V1.BusinessSchedule { TimeZone = Zone };
        foreach (var weekday in Enum.GetValues<Weekday>().Where(static d => d != Weekday.Unspecified))
        {
            var day = new V1.BusinessDay { Weekday = weekday, Open = weekday != Weekday.Sunday };
            if (day.Open)
            {
                day.Intervals.Add(new V1.OpeningInterval { OpensAt = "13:00", ClosesAt = "22:00" });
                day.Intervals.Add(new V1.OpeningInterval { OpensAt = "07:00", ClosesAt = "11:30" });
            }
            week.Days.Add(day);
        }
        // Beside a change of the hours the text is ignored, also one that could not be saved.
        var ignored = new string('x', BusinessSchedule.MaxText + 1);
        await SendAsync(new UpdateSiteContactRequest { SetBusinessSchedule = week, BusinessHours = ignored });
        var shown = await PublicAsync();
        Assert.Equal("Thứ hai – Thứ bảy: 07:00–11:30, 13:00–22:00\nChủ nhật: Nghỉ", shown.BusinessHours);
        Assert.Equal(Zone, shown.BusinessSchedule.TimeZone);
        Assert.Equal(week.Days.Select(static d => (d.Weekday, d.Open)), shown.BusinessSchedule.Days.Select(static d => (d.Weekday, d.Open)));
        Assert.Equal(
            [("07:00", "11:30"), ("13:00", "22:00")],
            shown.BusinessSchedule.Days[0].Intervals.Select(static i => (i.OpensAt, i.ClosesAt)));

        // An older client echoes the text and does not know the rest.
        var kept = await SendAsync(new UpdateSiteContactRequest { ExpectedVersion = 1, Address = "TP. Hồ Chí Minh", BusinessHours = shown.BusinessHours });
        Assert.Equal(shown.BusinessSchedule, kept.BusinessSchedule);
        Assert.Equal(GrpcStatus.Aborted, await TransportTests.CodeAsync(() => SendAsync(new UpdateSiteContactRequest { ExpectedVersion = 2 })));

        // What the contract does not allow.
        var unknownDay = week.Clone();
        unknownDay.Days[0].Weekday = Weekday.Unspecified;
        var badTime = week.Clone();
        badTime.Days[0].Intervals[0].OpensAt = "7:00";
        foreach (var refused in new[]
        {
            new UpdateSiteContactRequest { ExpectedVersion = 2, SetBusinessSchedule = unknownDay },
            new UpdateSiteContactRequest { ExpectedVersion = 2, SetBusinessSchedule = badTime },
            new UpdateSiteContactRequest { ExpectedVersion = 2, SetBusinessSchedule = new V1.BusinessSchedule() },
            new UpdateSiteContactRequest { ExpectedVersion = 2, ClearBusinessHours = false },
        })
        {
            Assert.Equal(GrpcStatus.InvalidArgument, await TransportTests.CodeAsync(() => SendAsync(refused)));
        }
        Assert.Equal(2, (await PublicAsync()).Version);

        var cleared = await SendAsync(new UpdateSiteContactRequest { ExpectedVersion = 2, ClearBusinessHours = true, BusinessHours = ignored });
        Assert.Equal((3L, "", null), (cleared.Version, cleared.BusinessHours, cleared.BusinessSchedule));
    }
}
