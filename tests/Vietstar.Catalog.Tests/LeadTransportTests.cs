using System.Net;
using Grpc.Core;
using Grpc.Net.Client;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Vietstar.Catalog.Tests.Support;
using Vietstar.Catalog.V1;
using Vietstar.Transport.Grpc.Catalog;
using static Vietstar.Catalog.Tests.TransportTests;
using P = Vietstar.Catalog.Domain.CatalogPermissions;

namespace Vietstar.Catalog.Tests;

/// <summary>The lead RPCs over the real gRPC-Web listener: the anonymous form, its admission limits and the staff service.</summary>
public sealed class LeadTransportTests
{
    private static SubmitLeadRequest Form(string version, string name = "Nguyễn Văn An", string note = "") => new()
    {
        Name = name,
        Phone = "0901 234 567",
        Note = note,
        Source = LeadSource.ContactPage,
        ConsentVersion = version,
        Consent = true,
    };

    [Fact]
    public async Task visitors_send_the_form_anonymously_within_the_address_limit()
    {
        await using var host = await CatalogHost.StartAsync(listen: true,
            services: s => s.Replace(ServiceDescriptor.Singleton(new LeadRateLimit(3, TimeSpan.FromMinutes(10)))));
        using var channel = Channel(host);
        var publicCatalog = new PublicCatalogService.PublicCatalogServiceClient(Browser(channel));
        var ct = TestContext.Current.CancellationToken;

        var consent = (await publicCatalog.GetLeadConsentAsync(new GetLeadConsentRequest(), cancellationToken: ct)).Consent;
        Assert.Equal("2026-12-v1", consent.Version);
        Assert.NotEmpty(consent.Text);

        // Unspecified source and a missing consent are input errors; they still count against the address.
        var noSource = Form(consent.Version);
        noSource.Source = LeadSource.Unspecified;
        Assert.Equal(StatusCode.InvalidArgument, await CodeAsync(async () => await publicCatalog.SubmitLeadAsync(noSource, cancellationToken: ct)));
        await publicCatalog.SubmitLeadAsync(Form(consent.Version, note: "Báo giá máy pha"), cancellationToken: ct);
        var stale = Form("1999-01-v0", note: "khác");
        Assert.Equal(StatusCode.FailedPrecondition, await CodeAsync(async () => await publicCatalog.SubmitLeadAsync(stale, cancellationToken: ct)));

        // The fourth request from this address inside the window is refused before it reaches the module.
        Assert.Equal(StatusCode.ResourceExhausted,
            await CodeAsync(async () => await publicCatalog.SubmitLeadAsync(Form(consent.Version, name: "Trần Bình"), cancellationToken: ct)));
        Assert.Equal(1, await host.CountAsync("SELECT count(*) FROM catalog_leads"));

        // Staff read it through the lead service, which needs a session; its answers are never cached.
        var leads = new LeadService.LeadServiceClient(Browser(channel));
        Assert.Equal(StatusCode.Unauthenticated, await CodeAsync(async () => await leads.ListLeadsAsync(new ListLeadsRequest(), cancellationToken: ct)));
        var reader = Session(Token(host, await host.StaffAsync("lead.reader", P.LeadsRead)));
        using var call = leads.ListLeadsAsync(new ListLeadsRequest(), reader, cancellationToken: ct);
        var lead = Assert.Single((await call.ResponseAsync).Leads);
        Assert.Equal("no-store", (await call.ResponseHeadersAsync).GetValue("cache-control"));
        Assert.Equal(("Nguyễn Văn An", "0901234567", LeadSource.ContactPage, ZaloStatus.Unchecked), (lead.Name, lead.Phone, lead.Source, lead.Zalo));

        var admin = Session(Token(host, host.Admin));
        var marked = (await leads.UpdateLeadAsync(new UpdateLeadRequest
        {
            Id = lead.Id,
            ExpectedVersion = lead.Version,
            Zalo = ZaloStatus.Found,
            Contacted = true,
        }, admin, cancellationToken: ct)).Lead;
        Assert.Equal(ZaloStatus.Found, marked.Zalo);
        Assert.NotNull(marked.ContactedAt);
        Assert.Equal(StatusCode.PermissionDenied, await CodeAsync(async () => await leads.EraseLeadAsync(new EraseLeadRequest
        {
            Id = lead.Id,
            ExpectedVersion = marked.Version,
            Reason = LeadErasureReason.Spam,
        }, reader, cancellationToken: ct)));
        Assert.Equal(StatusCode.InvalidArgument, await CodeAsync(async () => await leads.EraseLeadAsync(new EraseLeadRequest
        {
            Id = lead.Id,
            ExpectedVersion = marked.Version,
        }, admin, cancellationToken: ct)));
        await leads.EraseLeadAsync(new EraseLeadRequest { Id = lead.Id, ExpectedVersion = marked.Version, Reason = LeadErasureReason.CustomerRequest }, admin, cancellationToken: ct);
        Assert.Equal(0, await host.CountAsync("SELECT count(*) FROM catalog_leads"));
    }

    [Fact]
    public async Task the_form_accepts_8_kib_and_refuses_larger_bodies_unread()
    {
        await using var host = await CatalogHost.StartAsync(listen: true);
        var ct = TestContext.Current.CancellationToken;
        using var native = GrpcChannel.ForAddress(host.GrpcAddress!);
        var publicCatalog = new PublicCatalogService.PublicCatalogServiceClient(native);
        var version = (await publicCatalog.GetLeadConsentAsync(new GetLeadConsentRequest(), cancellationToken: ct)).Consent.Version;

        // A body over 8 KiB never reaches the module (nor the address limit): admission refuses it by its size.
        var oversized = Form(version, note: new string('a', 9 * 1024));
        Assert.Equal(StatusCode.ResourceExhausted, await CodeAsync(async () => await publicCatalog.SubmitLeadAsync(oversized, cancellationToken: ct)));

        // The largest form a visitor can send (Vietnamese text is up to 3 bytes a character in UTF-8) fits.
        await publicCatalog.SubmitLeadAsync(Form(version, name: new string('ệ', 100), note: new string('ộ', 1000)), cancellationToken: ct);
        Assert.Equal(1, await host.CountAsync("SELECT count(*) FROM catalog_leads"));
    }

    [Theory]
    [InlineData("203.0.113.7", "203.0.113.7")]
    [InlineData("::ffff:203.0.113.7", "203.0.113.7")]
    [InlineData("2001:db8:1:2:aaaa:bbbb:cccc:dddd", "2001:db8:1:2::/64")]
    [InlineData("2001:db8:1:2::1", "2001:db8:1:2::/64")]
    public void addresses_share_a_limit_by_ipv4_host_or_ipv6_network(string address, string partition) =>
        Assert.Equal(partition, LeadSubmissionLimiter.Partition(IPAddress.Parse(address)));

    [Fact]
    public void limits_come_from_the_environment_within_bounds()
    {
        Assert.Equal(LeadRateLimit.Default, LeadRateLimit.From(_ => null));
        Assert.Equal(new LeadRateLimit(20, TimeSpan.FromMinutes(60)), LeadRateLimit.From(name => name switch
        {
            "VIETSTAR_LEADS_IP_LIMIT" => "20",
            "VIETSTAR_LEADS_IP_WINDOW_MINUTES" => "60",
            _ => null,
        }));
        Assert.Throws<InvalidOperationException>(() => LeadRateLimit.From(name => name == "VIETSTAR_LEADS_IP_LIMIT" ? "0" : null));
        Assert.Throws<InvalidOperationException>(() => LeadRateLimit.From(name => name == "VIETSTAR_LEADS_IP_WINDOW_MINUTES" ? "-5" : null));
        Assert.Throws<InvalidOperationException>(() => Domain.LeadPolicy.From(name => name == "VIETSTAR_LEADS_RETENTION_DAYS" ? "0" : null));
        Assert.Equal(TimeSpan.FromDays(90), Domain.LeadPolicy.From(name => name == "VIETSTAR_LEADS_RETENTION_DAYS" ? "90" : null).Retention);
        Assert.Equal("unknown", LeadSubmissionLimiter.Partition(null));
    }
}
