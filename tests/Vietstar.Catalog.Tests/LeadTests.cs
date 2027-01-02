using Vietstar.Application;
using Vietstar.Catalog.Domain;
using Vietstar.Catalog.Features.EraseLead;
using Vietstar.Catalog.Features.GetLeadConsent;
using Vietstar.Catalog.Features.ListLeads;
using Vietstar.Catalog.Features.SubmitLead;
using Vietstar.Catalog.Features.UpdateLead;
using Vietstar.Catalog.Tests.Support;
using Vietstar.Catalog.Views;
using Vietstar.SharedKernel;
using static Vietstar.Catalog.Tests.Support.Fixtures;
using P = Vietstar.Catalog.Domain.CatalogPermissions;

namespace Vietstar.Catalog.Tests;

/// <summary>Website leads: the anonymous form, resubmissions, the hourly quota, consent, staff marks and listing.</summary>
public sealed class LeadTests
{
    private const string LeadEvents = "SELECT count(*) FROM outbox_events WHERE aggregate_type = 'catalog.lead'";

    [Fact]
    public async Task a_visitor_leaves_a_number_and_staff_see_it_with_its_consent_and_expiry()
    {
        await using var h = await CatalogHost.StartAsync();
        var consent = await h.SendAsync<LeadConsentView>(new GetLeadConsent(), Actor.Anonymous);
        Assert.Equal("2026-12-v1", consent.Version);
        Assert.Contains("6 tháng", consent.Text, StringComparison.Ordinal);

        await Leads.SubmitAsync(h, "  Nguyễn Văn An ", "+84 90 123 4567", "Cần tư vấn máy pha\r\nhai group", LeadSource.HomePage);

        var lead = Assert.Single(await Leads.ListAsync(h));
        Assert.Equal(("Nguyễn Văn An", "0901234567", "Cần tư vấn máy pha\nhai group"), (lead.Name, lead.Phone, lead.Note));
        Assert.Equal((LeadSource.HomePage, ZaloStatus.Unchecked, 1L), (lead.Source, lead.Zalo, lead.Version));
        Assert.Null(lead.ZaloCheckedAt);
        Assert.Null(lead.ContactedAt);
        Assert.Equal(TimeSpan.FromDays(180), lead.ExpiresAt - lead.CreatedAt);
        Assert.Equal(1, await h.CountAsync(
            "SELECT count(*) FROM catalog_leads WHERE id = $1 AND consent_version = '2026-12-v1' AND consented_at = created_at", lead.Id));
        // The audit record names the lead, with no actor: the visitor is anonymous.
        Assert.Equal(1, await h.CountAsync(
            "SELECT count(*) FROM audit_records WHERE action = 'catalog.lead.submitted' AND resource_type = 'catalog.lead' AND resource_id = $1 AND actor_id IS NULL",
            lead.Id));
    }

    [Fact]
    public async Task each_new_lead_enqueues_one_event_that_carries_only_its_id()
    {
        await using var h = await CatalogHost.StartAsync();
        await Leads.SubmitAsync(h, "An", "0901234567", "Máy xay");
        // Absorbed, trapped and refused submissions add nothing.
        await Leads.SubmitAsync(h, "An", "0901234567", "Máy xay");
        await Leads.SubmitAsync(h, "Bot", "0912345678", trap: "https://spam.example");
        await CodeAsync(() => Leads.SubmitAsync(h, "Chi", "0923456789", version: "1999-01-v0"));

        var lead = Assert.Single(await Leads.ListAsync(h));
        Assert.Equal(1, await h.CountAsync(
            """
            SELECT count(*) FROM outbox_events
            WHERE event_type = 'catalog.lead.submitted' AND schema_version = 1 AND aggregate_type = 'catalog.lead'
              AND aggregate_id = $1 AND aggregate_version = 1 AND payload = jsonb_build_object('lead_id', $1::text)
            """, lead.Id));
        Assert.Equal(1, await h.CountAsync(LeadEvents));

        // A different need from the same number is a new lead with its own event.
        await Leads.SubmitAsync(h, "An", "0901234567", "Máy pha");
        Assert.Equal(2, await h.CountAsync(LeadEvents));
    }

    [Fact]
    public async Task a_lead_whose_event_cannot_be_written_is_not_stored()
    {
        await using var h = await CatalogHost.StartAsync();
        await h.ExecuteAsync("""
            CREATE FUNCTION test_fail_event() RETURNS trigger LANGUAGE plpgsql AS
            $$ BEGIN RAISE EXCEPTION 'injected outbox failure'; END $$
            """);
        await h.ExecuteAsync("CREATE TRIGGER test_fail_event BEFORE INSERT ON outbox_events FOR EACH ROW EXECUTE FUNCTION test_fail_event()");

        Assert.Equal(ErrorCode.Infrastructure, await CodeAsync(() => Leads.SubmitAsync(h, "An", "0901234567")));

        Assert.Equal(0, await h.CountAsync("SELECT count(*) FROM catalog_leads"));
        Assert.Equal(0, await h.CountAsync("SELECT count(*) FROM audit_records WHERE resource_type = 'catalog.lead'"));
    }

    [Fact]
    public async Task a_resubmission_is_absorbed_but_a_different_need_is_kept()
    {
        await using var h = await CatalogHost.StartAsync();
        await Leads.SubmitAsync(h, "Trần Bình", "0901 234 567", "Máy xay");
        // A double click or a retry: same number, same name and note apart from spacing and case.
        await Leads.SubmitAsync(h, "trần  bình", "090-123-4567", "  máy   XAY ");
        Assert.Single(await Leads.ListAsync(h));

        // The same number with another need is a new request.
        await Leads.SubmitAsync(h, "Trần Bình", "0901234567", "Máy pha");
        Assert.Equal(2, (await Leads.ListAsync(h)).Count);

        // Outside the window, the same request is a new one too.
        await Leads.AgeAsync(h, TimeSpan.FromMinutes(11));
        await Leads.SubmitAsync(h, "Trần Bình", "0901234567", "Máy xay");
        Assert.Equal(3, (await Leads.ListAsync(h)).Count);
    }

    [Fact]
    public async Task concurrent_identical_submissions_store_one_lead()
    {
        await using var h = await CatalogHost.StartAsync();
        var version = await Leads.ConsentVersionAsync(h);
        await Task.WhenAll(Enumerable.Range(0, 20).Select(_ => Leads.SubmitAsync(h, "Lê Chi", "0912345678", "Báo giá", version: version)));
        Assert.Single(await Leads.ListAsync(h));
        Assert.Equal(1, await h.CountAsync("SELECT count(*) FROM audit_records WHERE action = 'catalog.lead.submitted'"));
        Assert.Equal(1, await h.CountAsync(LeadEvents));
    }

    [Fact]
    public async Task the_hourly_quota_is_atomic_and_refuses_known_and_new_numbers_alike()
    {
        await using var h = await Leads.StartAsync(LeadPolicy.Default with { HourlyQuota = 5 });
        var version = await Leads.ConsentVersionAsync(h);
        var outcomes = await Task.WhenAll(Enumerable.Range(0, 12).Select(async i =>
        {
            try
            {
                await Leads.SubmitAsync(h, $"Khách {i}", $"09{i:D8}", version: version);
                return (ErrorCode?)null;
            }
            catch (VietstarException error)
            {
                return error.Code;
            }
        }));
        Assert.Equal(5, outcomes.Count(o => o is null));
        Assert.All(outcomes.Where(o => o is not null), o => Assert.Equal(ErrorCode.ResourceExhausted, o));
        Assert.Equal(5, await h.CountAsync("SELECT count(*) FROM catalog_leads"));
        Assert.Equal(5, await h.CountAsync(LeadEvents));

        // With the quota reached, a number already stored (an exact resubmission) and a new number get the same
        // refusal: the answer reveals nothing about which numbers were sent.
        var stored = (await Leads.ListAsync(h))[0];
        Assert.Equal(ErrorCode.ResourceExhausted, await CodeAsync(() => Leads.SubmitAsync(h, stored.Name, stored.Phone, version: version)));
        Assert.Equal(ErrorCode.ResourceExhausted, await CodeAsync(() => Leads.SubmitAsync(h, "Người mới", "0987654321", version: version)));

        // An hour later the form accepts requests again.
        await Leads.AgeAsync(h, TimeSpan.FromMinutes(61));
        await Leads.SubmitAsync(h, "Người mới", "0987654321", version: version);
        Assert.Equal(6, await h.CountAsync("SELECT count(*) FROM catalog_leads"));
    }

    [Fact]
    public async Task consent_is_required_and_must_be_the_wording_in_effect()
    {
        await using var h = await CatalogHost.StartAsync();
        var first = await Leads.ConsentVersionAsync(h);
        Assert.Equal(ErrorCode.InvalidInput, await CodeAsync(() => h.SendAsync<LeadSubmitted>(
            new SubmitLead(new LeadInput("An", "0901234567", ""), LeadSource.ContactPage, first, Consent: false), Actor.Anonymous)));
        Assert.Equal(ErrorCode.FailedPrecondition, await CodeAsync(() => Leads.SubmitAsync(h, "An", "0901234567", version: "1999-01-v0")));
        await Leads.SubmitAsync(h, "An", "0901234567", "trước", version: first);

        // A new wording takes effect: the form must show it before the next submission is accepted, and the earlier
        // lead keeps the exact wording its visitor agreed to.
        await h.ExecuteAsync(
            "INSERT INTO catalog_lead_consents (version, text, effective_from) VALUES ('2027-01-v2', 'Lời đồng ý mới.', now() - interval '1 minute')");
        Assert.Equal("2027-01-v2", await Leads.ConsentVersionAsync(h));
        Assert.Equal(ErrorCode.FailedPrecondition, await CodeAsync(() => Leads.SubmitAsync(h, "Bình", "0912345678", version: first)));
        await Leads.SubmitAsync(h, "Bình", "0912345678", version: "2027-01-v2");
        Assert.Equal(1, await h.CountAsync(
            """
            SELECT count(*) FROM catalog_leads l JOIN catalog_lead_consents c ON c.version = l.consent_version
            WHERE l.note = 'trước' AND c.text LIKE 'Tôi đồng ý để Vietstar liên hệ%'
            """));
    }

    [Theory]
    [InlineData("", "0901234567", 0)]
    [InlineData("   ", "0901234567", 0)]
    [InlineData("An", "", 0)]
    [InlineData("An", "0901", 0)]
    [InlineData("An", "0901234567abc", 0)]
    [InlineData("An", "0901234567", 1001)]
    [InlineData("x", "0901234567", 0)]
    public async Task invalid_fields_are_refused_and_nothing_is_stored(string name, string phone, int noteLength)
    {
        await using var h = await CatalogHost.StartAsync();
        // "x" stands for a name one character too long.
        var fullName = name == "x" ? new string('a', 101) : name;
        Assert.Equal(ErrorCode.InvalidInput, await CodeAsync(() => Leads.SubmitAsync(h, fullName, phone, new string('a', noteLength))));
        Assert.Equal(0, await h.CountAsync("SELECT count(*) FROM catalog_leads"));
    }

    [Fact]
    public async Task a_filled_trap_field_is_answered_like_success_and_stores_nothing()
    {
        await using var h = await CatalogHost.StartAsync();
        await Leads.SubmitAsync(h, "Bot", "0901234567", trap: "https://spam.example");
        Assert.Equal(0, await h.CountAsync("SELECT count(*) FROM catalog_leads"));
        Assert.Equal(0, await h.CountAsync("SELECT count(*) FROM audit_records WHERE resource_type = 'catalog.lead'"));
    }

    [Fact]
    public async Task staff_marks_record_who_and_when_and_filter_the_list()
    {
        await using var h = await CatalogHost.StartAsync();
        await Leads.SubmitAsync(h, "An", "0901234567");
        await Leads.SubmitAsync(h, "Bình", "0912345678");
        var staff = await h.StaffAsync("lead.caller", P.LeadsRead, P.LeadsManage);
        var lead = (await Leads.ListAsync(h)).Single(l => l.Name == "An");

        var found = await h.SendAsync<LeadView>(new UpdateLead(lead.Id, lead.Version, ZaloStatus.Found, Contacted: false), staff);
        Assert.Equal((ZaloStatus.Found, 2L), (found.Zalo, found.Version));
        Assert.NotNull(found.ZaloCheckedAt);
        Assert.Null(found.ContactedAt);
        // A stale version is refused.
        Assert.Equal(ErrorCode.ConcurrencyConflict, await CodeAsync(() => h.SendAsync<LeadView>(new UpdateLead(lead.Id, lead.Version, ZaloStatus.NotFound, false), staff)));

        // Marking it contacted keeps the earlier Zalo mark, its time and who set it.
        var contacted = await h.SendAsync<LeadView>(new UpdateLead(lead.Id, found.Version, ZaloStatus.Found, Contacted: true), h.Admin);
        Assert.Equal(found.ZaloCheckedAt, contacted.ZaloCheckedAt);
        Assert.NotNull(contacted.ContactedAt);
        Assert.Equal(1L, await h.ScalarAsync<long>(
            "SELECT count(*) FROM catalog_leads WHERE id = $1 AND zalo_checked_by = $2 AND contacted_by = $3",
            lead.Id, staff.PrincipalIdOrNull!.Value.Value, h.AdminId.Value));

        Assert.Equal("An", Assert.Single(await Leads.ListAsync(h, zalo: ZaloStatus.Found)).Name);
        Assert.Equal("Bình", Assert.Single(await Leads.ListAsync(h, zalo: ZaloStatus.Unchecked)).Name);
        Assert.Equal("An", Assert.Single(await Leads.ListAsync(h, contacted: true)).Name);
        Assert.Equal("Bình", Assert.Single(await Leads.ListAsync(h, contacted: false)).Name);

        // Back to unchecked clears the mark and its author.
        var cleared = await h.SendAsync<LeadView>(new UpdateLead(lead.Id, contacted.Version, ZaloStatus.Unchecked, Contacted: false), staff);
        Assert.Null(cleared.ZaloCheckedAt);
        Assert.Null(cleared.ContactedAt);
        Assert.Equal(3, await h.CountAsync("SELECT count(*) FROM audit_records WHERE action = 'catalog.lead.updated' AND resource_id = $1", lead.Id));
    }

    [Fact]
    public async Task an_unchanged_update_keeps_the_version_and_is_still_audited()
    {
        await using var h = await CatalogHost.StartAsync();
        await Leads.SubmitAsync(h, "An", "0901234567");
        var staff = await h.StaffAsync("lead.caller", P.LeadsRead, P.LeadsManage);
        var reader = await h.StaffAsync("lead.reader", P.LeadsRead);
        var lead = Assert.Single(await Leads.ListAsync(h));
        var marked = await h.SendAsync<LeadView>(new UpdateLead(lead.Id, lead.Version, ZaloStatus.Found, Contacted: true), staff);
        var updatedAt = await h.ScalarAsync<DateTime>("SELECT updated_at FROM catalog_leads WHERE id = $1", lead.Id);

        var same = await h.SendAsync<LeadView>(new UpdateLead(lead.Id, marked.Version, ZaloStatus.Found, Contacted: true), h.Admin);

        Assert.Equal(marked, same);
        Assert.Equal(updatedAt, await h.ScalarAsync<DateTime>("SELECT updated_at FROM catalog_leads WHERE id = $1", lead.Id));
        Assert.Equal(1L, await h.ScalarAsync<long>(
            "SELECT count(*) FROM catalog_leads WHERE id = $1 AND zalo_checked_by = $2 AND contacted_by = $2",
            lead.Id, staff.PrincipalIdOrNull!.Value.Value));
        Assert.Equal(2, await h.CountAsync("SELECT count(*) FROM audit_records WHERE action = 'catalog.lead.updated' AND resource_id = $1", lead.Id));
        // Refusals do not depend on whether anything would change.
        Assert.Equal(ErrorCode.ConcurrencyConflict, await CodeAsync(() => h.SendAsync<LeadView>(new UpdateLead(lead.Id, lead.Version, ZaloStatus.Found, true), staff)));
        Assert.Equal(ErrorCode.PermissionDenied, await CodeAsync(() => h.SendAsync<LeadView>(new UpdateLead(lead.Id, marked.Version, ZaloStatus.Found, true), reader)));
        // Someone editing from the same version is not in conflict with the unchanged submission.
        var changed = await h.SendAsync<LeadView>(new UpdateLead(lead.Id, marked.Version, ZaloStatus.NotFound, Contacted: true), staff);
        Assert.Equal(marked.Version + 1, changed.Version);
    }

    [Fact]
    public async Task staff_list_pages_with_keyset_cursors_bound_to_the_filter()
    {
        await using var h = await CatalogHost.StartAsync();
        var version = await Leads.ConsentVersionAsync(h);
        for (var i = 0; i < 7; i++)
        {
            await Leads.SubmitAsync(h, $"Khách {i}", $"09{i:D8}", version: version);
        }
        var seen = new List<Guid>();
        string? token = null;
        var pages = 0;
        do
        {
            var page = await h.SendAsync<LeadPage>(new ListLeads(3, token), h.Admin);
            seen.AddRange(page.Leads.Select(l => l.Id));
            token = page.NextCursor;
            pages++;
        }
        while (token is not null);
        Assert.Equal(3, pages);
        Assert.Equal(7, seen.Distinct().Count());
        // Newest first.
        Assert.Equal("Khách 6", (await Leads.ListAsync(h))[0].Name);

        var first = await h.SendAsync<LeadPage>(new ListLeads(3), h.Admin);
        Assert.Equal(ErrorCode.InvalidInput, await CodeAsync(() => h.SendAsync<LeadPage>(new ListLeads(3, first.NextCursor, ZaloStatus.Found), h.Admin)));
        Assert.Equal(ErrorCode.InvalidInput, await CodeAsync(() => h.SendAsync<LeadPage>(new ListLeads(3, "garbage"), h.Admin)));
        Assert.Equal(ErrorCode.InvalidInput, await CodeAsync(() => h.SendAsync<LeadPage>(new ListLeads(101), h.Admin)));
    }

    [Fact]
    public async Task each_lead_request_demands_its_own_permission()
    {
        await using var h = await CatalogHost.StartAsync();
        await Leads.SubmitAsync(h, "An", "0901234567");
        var lead = Assert.Single(await Leads.ListAsync(h));
        var reader = await h.StaffAsync("lead.reader", P.LeadsRead);
        var manager = await h.StaffAsync("lead.manager", P.LeadsRead, P.LeadsManage);
        var eraser = await h.StaffAsync("lead.eraser", P.LeadsDelete);

        await h.SendAsync<LeadPage>(new ListLeads(10), reader);
        Assert.Equal(ErrorCode.PermissionDenied, await CodeAsync(() => h.SendAsync<LeadView>(new UpdateLead(lead.Id, 1, ZaloStatus.Found, false), reader)));
        var marked = await h.SendAsync<LeadView>(new UpdateLead(lead.Id, 1, ZaloStatus.Found, false), manager);
        Assert.Equal(ErrorCode.PermissionDenied, await CodeAsync(() => h.SendAsync<LeadErased>(new EraseLead(lead.Id, marked.Version, LeadErasureReason.Spam), manager)));
        Assert.Equal(ErrorCode.PermissionDenied, await CodeAsync(() => h.SendAsync<LeadPage>(new ListLeads(10), eraser)));
        await h.SendAsync<LeadErased>(new EraseLead(lead.Id, marked.Version, LeadErasureReason.Spam), eraser);

        // Nobody without a session reads or changes leads; services are refused too.
        Assert.Equal(ErrorCode.Unauthenticated, await CodeAsync(() => h.SendAsync<LeadPage>(new ListLeads(10), Actor.Anonymous)));
        Assert.Equal(ErrorCode.PermissionDenied, await CodeAsync(() => h.SendAsync<LeadPage>(new ListLeads(10), Actor.Service(PrincipalId.Generate()))));

        // Exactly one permission each, with the command lock for changes; the public requests ask for none.
        await Leads.SubmitAsync(h, "Bình", "0912345678");
        var other = Assert.Single(await Leads.ListAsync(h));
        var cases = new (Func<Task> Send, (string, GrantLock)[] Expected)[]
        {
            (() => h.SendAsync<LeadPage>(new ListLeads(10), h.Admin), [(P.LeadsRead, GrantLock.None)]),
            (() => h.SendAsync<LeadView>(new UpdateLead(other.Id, other.Version, ZaloStatus.NotFound, true), h.Admin), [(P.LeadsManage, GrantLock.Shared)]),
            (() => h.SendAsync<LeadErased>(new EraseLead(other.Id, other.Version + 1, LeadErasureReason.Mistake), h.Admin), [(P.LeadsDelete, GrantLock.Shared)]),
            (() => h.SendAsync<LeadConsentView>(new GetLeadConsent(), Actor.Anonymous), []),
            (() => Leads.SubmitAsync(h, "Chi", "0923456789"), []),
        };
        foreach (var (send, expected) in cases)
        {
            h.Access.ClearDemands();
            await send();
            Assert.Equal(expected, h.Access.Demands.Select(d => (d.Permission, d.Lock)));
            Assert.All(h.Access.Demands, d => Assert.Equal(AccessScope.Global, d.Scope));
        }
    }
}
