using System.Net;
using Grpc.Core;
using Grpc.Net.Client;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Vietstar.Catalog.Tests.Support;
using Vietstar.Catalog.V1;
using Vietstar.Transport.Grpc;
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

    /// <summary>A form the module refuses as input; like every request it takes one permit of its address.</summary>
    private static async Task<StatusCode> SendAsync(PublicCatalogService.PublicCatalogServiceClient publicCatalog, string forwardedFor)
    {
        var form = Form("unused");
        form.Source = LeadSource.Unspecified;
        var headers = new Metadata { { "x-forwarded-for", forwardedFor } };
        return await CodeAsync(async () => await publicCatalog.SubmitLeadAsync(form, headers, cancellationToken: TestContext.Current.CancellationToken));
    }

    private static Action<IServiceCollection> Limits(int permits, params string[] trustedProxies) => services =>
    {
        services.Replace(ServiceDescriptor.Singleton(new LeadRateLimit(permits, TimeSpan.FromMinutes(10))));
        services.Replace(ServiceDescriptor.Singleton(
            new WebSecurity(["http://localhost:4200"], CookieMode.Secure, TrustedProxies.Parse(trustedProxies))));
    };

    /// <summary>
    /// Behind the edge (the trusted peer, here this test on loopback) every client has its own allowance: the address
    /// the edge names, not the edge's. One client using its allowance up leaves the next client's whole.
    /// </summary>
    [Fact]
    public async Task clients_behind_the_edge_each_have_their_own_allowance()
    {
        // S1313: the addresses are test vectors (tailnet clients), not configuration.
#pragma warning disable S1313
        await using var host = await CatalogHost.StartAsync(listen: true, services: Limits(2, "127.0.0.1"));
        using var channel = Channel(host);
        var publicCatalog = new PublicCatalogService.PublicCatalogServiceClient(Browser(channel));

        Assert.Equal(StatusCode.InvalidArgument, await SendAsync(publicCatalog, "100.101.102.103"));
        Assert.Equal(StatusCode.InvalidArgument, await SendAsync(publicCatalog, "100.101.102.103"));
        Assert.Equal(StatusCode.ResourceExhausted, await SendAsync(publicCatalog, "100.101.102.103"));
        // A second client is not throttled with the first, and the first stays refused.
        Assert.Equal(StatusCode.InvalidArgument, await SendAsync(publicCatalog, "100.101.102.104"));
        Assert.Equal(StatusCode.ResourceExhausted, await SendAsync(publicCatalog, "100.101.102.103"));
        // What a client put before the address the edge appended names nobody: it is still the first client.
        Assert.Equal(StatusCode.ResourceExhausted, await SendAsync(publicCatalog, "203.0.113.9, 100.101.102.103"));
        // IPv6 clients are counted by their /64 network.
        Assert.Equal(StatusCode.InvalidArgument, await SendAsync(publicCatalog, "2001:db8:1:2::1"));
        Assert.Equal(StatusCode.InvalidArgument, await SendAsync(publicCatalog, "2001:db8:1:2:aaaa:bbbb:cccc:dddd"));
        Assert.Equal(StatusCode.ResourceExhausted, await SendAsync(publicCatalog, "2001:db8:1:2::2"));
        Assert.Equal(StatusCode.InvalidArgument, await SendAsync(publicCatalog, "2001:db8:1:3::1"));
#pragma warning restore S1313
    }

    /// <summary>A peer that is not the edge is itself the client: a new forged address on every request buys no new allowance.</summary>
    [Fact]
    public async Task a_direct_client_gets_no_new_allowance_for_a_forged_address()
    {
#pragma warning disable S1313
        await using var host = await CatalogHost.StartAsync(listen: true, services: Limits(2));
        using var channel = Channel(host);
        var publicCatalog = new PublicCatalogService.PublicCatalogServiceClient(Browser(channel));

        Assert.Equal(StatusCode.InvalidArgument, await SendAsync(publicCatalog, "100.101.102.103"));
        Assert.Equal(StatusCode.InvalidArgument, await SendAsync(publicCatalog, "100.101.102.104"));
        Assert.Equal(StatusCode.ResourceExhausted, await SendAsync(publicCatalog, "100.101.102.105"));
        Assert.Equal(StatusCode.ResourceExhausted, await SendAsync(publicCatalog, "2001:db8::17"));
#pragma warning restore S1313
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
