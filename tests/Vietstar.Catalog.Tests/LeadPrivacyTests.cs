using System.Collections.Concurrent;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Vietstar.Catalog.Domain;
using Vietstar.Catalog.Features;
using Vietstar.Catalog.Features.EraseLead;
using Vietstar.Catalog.Features.ExpireLeads;
using Vietstar.Catalog.Features.UpdateLead;
using Vietstar.Catalog.Maintenance;
using Vietstar.Catalog.Tests.Support;
using Vietstar.Catalog.Views;
using Vietstar.SharedKernel;
using static Vietstar.Catalog.Tests.Support.Fixtures;

namespace Vietstar.Catalog.Tests;

/// <summary>What happens to a visitor's data: erasure, expiry, and what audit records and logs never hold.</summary>
public sealed class LeadPrivacyTests
{
    private const string Name = "Phạm Riêng Tư";
    private const string Phone = "0977111222";
    private const string Note = "Ghi chú bí mật 42";

    [Fact]
    public async Task erasing_deletes_the_lead_and_audits_only_its_id_and_reason()
    {
        await using var h = await CatalogHost.StartAsync();
        await Leads.SubmitAsync(h, Name, Phone, Note);
        var lead = Assert.Single(await Leads.ListAsync(h));

        await h.SendAsync<LeadErased>(new EraseLead(lead.Id, lead.Version, LeadErasureReason.ConsentWithdrawn), h.Admin);

        Assert.Equal(0, await h.CountAsync("SELECT count(*) FROM catalog_leads"));
        Assert.Equal(1, await h.CountAsync(
            """
            SELECT count(*) FROM audit_records
            WHERE action = 'catalog.lead.erased' AND resource_id = $1 AND reason_code = 'consent_withdrawn'
              AND note IS NULL AND detail IS NULL
            """, lead.Id));
        Assert.Equal(ErrorCode.NotFound, await CodeAsync(() => h.SendAsync<LeadErased>(new EraseLead(lead.Id, lead.Version, LeadErasureReason.Spam), h.Admin)));
    }

    [Fact]
    public async Task audit_records_and_logs_never_hold_what_the_visitor_typed()
    {
        var logs = new CapturingLogs();
        await using var h = await CatalogHost.StartAsync(services: services =>
        {
            services.AddSingleton<ILoggerProvider>(logs);
            services.Configure<LoggerFilterOptions>(o => o.MinLevel = LogLevel.Trace);
        });
        // Accepted, resubmitted, refused for stale consent, refused as invalid, marked, then erased.
        await Leads.SubmitAsync(h, Name, Phone, Note);
        await Leads.SubmitAsync(h, Name, Phone, Note);
        await CodeAsync(() => Leads.SubmitAsync(h, Name, Phone, Note, version: "1999-01-v0"));
        await CodeAsync(() => Leads.SubmitAsync(h, Name, Phone + "x", Note));
        var lead = Assert.Single(await Leads.ListAsync(h));
        var marked = await h.SendAsync<LeadView>(new UpdateLead(lead.Id, lead.Version, ZaloStatus.Found, true), h.Admin);
        await h.SendAsync<LeadErased>(new EraseLead(lead.Id, marked.Version, LeadErasureReason.CustomerRequest), h.Admin);

        Assert.True(await h.CountAsync("SELECT count(*) FROM audit_records WHERE resource_type = 'catalog.lead'") >= 3);
        // The capture works: the host's debug and information lines are in it.
        Assert.NotEmpty(logs.Lines);
        foreach (var secret in new[] { Name, Phone, Note, "Riêng Tư", "977111222" })
        {
            Assert.Equal(0L, await h.ScalarAsync<long>(
                "SELECT count(*) FROM audit_records a WHERE strpos(row_to_json(a)::text, $1) > 0", secret));
            Assert.DoesNotContain(logs.Lines, line => line.Contains(secret, StringComparison.Ordinal));
            Assert.Equal(0L, await h.ScalarAsync<long>(
                "SELECT count(*) FROM outbox_events e WHERE strpos(row_to_json(e)::text, $1) > 0", secret));
        }
        Assert.Equal(0, await h.CountAsync("SELECT count(*) FROM catalog_leads"));
        // The one accepted lead left one event; erasing it leaves only the opaque id there.
        Assert.Equal(1, await h.CountAsync("SELECT count(*) FROM outbox_events WHERE aggregate_type = 'catalog.lead'"));
    }

    [Fact]
    public async Task an_expired_lead_is_hidden_and_refused_before_the_worker_deletes_it()
    {
        await using var h = await CatalogHost.StartAsync();
        await Leads.SubmitAsync(h, Name, Phone, Note);
        var lead = Assert.Single(await Leads.ListAsync(h));
        await h.ExecuteAsync("UPDATE catalog_leads SET expires_at = now() - interval '1 second', consented_at = now() - interval '200 days'");

        Assert.Empty(await Leads.ListAsync(h));
        Assert.Equal(ErrorCode.NotFound, await CodeAsync(() => h.SendAsync<LeadView>(new UpdateLead(lead.Id, lead.Version, ZaloStatus.Found, false), h.Admin)));
        Assert.Equal(ErrorCode.NotFound, await CodeAsync(() => h.SendAsync<LeadErased>(new EraseLead(lead.Id, lead.Version, LeadErasureReason.Spam), h.Admin)));
    }

    [Fact]
    public async Task expiry_deletes_only_expired_leads_in_batches_and_only_for_maintenance()
    {
        await using var h = await CatalogHost.StartAsync();
        var past = DateTimeOffset.UtcNow.AddMinutes(-5);
        for (var i = 0; i < 7; i++)
        {
            await Leads.InsertAsync(h, past.AddSeconds(i));
        }
        var live = await Leads.InsertAsync(h, DateTimeOffset.UtcNow.AddDays(30));

        // Oldest expiry first, at most one batch per call.
        Assert.Equal(3, await CatalogMaintenance.ExpireLeadsAsync(h.Services, 3, CancellationToken.None));
        Assert.Equal(0L, await h.ScalarAsync<long>("SELECT count(*) FROM catalog_leads WHERE expires_at < $1", past.AddSeconds(3)));
        Assert.Equal(3, await CatalogMaintenance.ExpireLeadsAsync(h.Services, 3, CancellationToken.None));
        Assert.Equal(1, await CatalogMaintenance.ExpireLeadsAsync(h.Services, 3, CancellationToken.None));
        Assert.Equal(0, await CatalogMaintenance.ExpireLeadsAsync(h.Services, 3, CancellationToken.None));
        Assert.Equal(1, await h.CountAsync("SELECT count(*) FROM catalog_leads WHERE id = $1", live));

        // Only the catalog maintenance principal may run it.
        Assert.Equal(ErrorCode.PermissionDenied, await CodeAsync(() => h.SendAsync<long>(new ExpireLeads(), h.Admin)));
        Assert.Equal(ErrorCode.PermissionDenied, await CodeAsync(() => h.SendAsync<long>(new ExpireLeads(), Actor.Service(PrincipalId.Generate()))));
        Assert.Equal(ErrorCode.Unauthenticated, await CodeAsync(() => h.SendAsync<long>(new ExpireLeads(), Actor.Anonymous)));
        Assert.Equal(0, await h.SendAsync<long>(new ExpireLeads(), Actor.Service(CatalogAccess.Maintenance)));
    }

    [Fact]
    public async Task concurrent_expiry_runs_delete_disjoint_rows_without_waiting_on_each_other()
    {
        await using var h = await CatalogHost.StartAsync();
        var past = DateTimeOffset.UtcNow.AddHours(-1);
        for (var i = 0; i < 60; i++)
        {
            await Leads.InsertAsync(h, past.AddSeconds(i), $"09{i:D8}");
        }
        // Five workers drain at once, as several worker replicas would.
        var totals = await Task.WhenAll(Enumerable.Range(0, 5).Select(_ => Task.Run(async () =>
        {
            long total = 0;
            while (await CatalogMaintenance.ExpireLeadsAsync(h.Services, 7, CancellationToken.None) is var count and > 0)
            {
                total += count;
            }
            return total;
        })));
        Assert.Equal(60, totals.Sum());
        Assert.Equal(0, await h.CountAsync("SELECT count(*) FROM catalog_leads"));
    }

    /// <summary>Every log line the host writes, formatted, with exception messages.</summary>
    private sealed class CapturingLogs : ILoggerProvider
    {
        private readonly ConcurrentQueue<string> _lines = new();

        public IReadOnlyCollection<string> Lines => _lines;

        public ILogger CreateLogger(string categoryName) => new Logger(_lines);

        public void Dispose()
        {
            // Nothing to release.
        }

        private sealed class Logger(ConcurrentQueue<string> lines) : ILogger
        {
            public IDisposable? BeginScope<TState>(TState state) where TState : notnull => null;

            public bool IsEnabled(LogLevel logLevel) => true;

            public void Log<TState>(LogLevel logLevel, Microsoft.Extensions.Logging.EventId eventId, TState state, Exception? exception, Func<TState, Exception?, string> formatter) =>
                lines.Enqueue($"{formatter(state, exception)} {exception}");
        }
    }
}
