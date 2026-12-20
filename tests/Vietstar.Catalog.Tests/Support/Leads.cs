using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Vietstar.Catalog.Domain;
using Vietstar.Catalog.Features.GetLeadConsent;
using Vietstar.Catalog.Features.ListLeads;
using Vietstar.Catalog.Features.SubmitLead;
using Vietstar.Catalog.Views;
using Vietstar.SharedKernel;

namespace Vietstar.Catalog.Tests.Support;

/// <summary>Lead test helpers: submissions as the website sends them, and rows placed directly for retention tests.</summary>
public static class Leads
{
    /// <summary>Starts a host whose lead policy is <paramref name="policy"/> instead of the default.</summary>
    public static Task<CatalogHost> StartAsync(LeadPolicy policy, bool listen = false) =>
        CatalogHost.StartAsync(listen, services => services.Replace(ServiceDescriptor.Singleton(policy)));

    public static async Task<string> ConsentVersionAsync(CatalogHost h) =>
        (await h.SendAsync<LeadConsentView>(new GetLeadConsent(), Actor.Anonymous)).Version;

    public static async Task SubmitAsync(
        CatalogHost h, string name, string phone, string note = "", LeadSource source = LeadSource.ContactPage, string? version = null, string trap = "")
    {
        version ??= await ConsentVersionAsync(h);
        await h.SendAsync<LeadSubmitted>(new SubmitLead(new LeadInput(name, phone, note), source, version, Consent: true, trap), Actor.Anonymous);
    }

    public static async Task<IReadOnlyList<LeadView>> ListAsync(CatalogHost h, ZaloStatus? zalo = null, bool? contacted = null) =>
        (await h.SendAsync<LeadPage>(new ListLeads(100, null, zalo, contacted), h.Admin)).Leads;

    /// <summary>A lead row written directly (no quota, no audit), expiring at <paramref name="expiresAt"/>.</summary>
    public static async Task<Guid> InsertAsync(CatalogHost h, DateTimeOffset expiresAt, string phone = "0901234567")
    {
        var id = Guid.CreateVersion7();
        await h.ExecuteAsync(
            """
            INSERT INTO catalog_leads (id, name, phone, note, source, consent_version, consented_at, expires_at,
                                       zalo_status, version, created_at, updated_at)
            SELECT $1, 'Khách thử', $2, '', 'contact_page', version, $3 - interval '200 days', $3,
                   'unchecked', 1, $3 - interval '200 days', $3 - interval '200 days'
            FROM catalog_lead_consents ORDER BY effective_from LIMIT 1
            """,
            id, phone, expiresAt);
        return id;
    }

    /// <summary>Moves every lead's submission time back, as if it had been sent <paramref name="age"/> earlier.</summary>
    public static Task AgeAsync(CatalogHost h, TimeSpan age) =>
        h.ExecuteAsync("UPDATE catalog_leads SET created_at = created_at - $1, consented_at = consented_at - $1", age);
}
