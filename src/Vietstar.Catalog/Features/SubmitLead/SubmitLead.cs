using System.Text.Json.Nodes;
using FluentValidation;
using Mediator;
using Microsoft.Extensions.Logging;
using Vietstar.Application;
using Vietstar.Catalog.Domain;
using Vietstar.Catalog.Persistence;
using Vietstar.Database;
using Vietstar.Database.Pipeline;
using Vietstar.SharedKernel;

namespace Vietstar.Catalog.Features.SubmitLead;

/// <summary>
/// A website visitor asks to be contacted. Anyone may send it, so the answer never tells a stored number apart
/// from a new one: an accepted request, a resubmission and a trapped bot all get the same empty answer.
/// <see cref="Trap"/> is the form's hidden field; people leave it empty.
/// </summary>
public sealed record SubmitLead(LeadInput Fields, LeadSource Source, string ConsentVersion, bool Consent, string Trap = "")
    : IAppCommand<LeadSubmitted>
{
    static string IAppCommand<LeadSubmitted>.Name => "catalog.lead.submit";
}

/// <summary>The same answer for every accepted submission.</summary>
public sealed record LeadSubmitted
{
    public static readonly LeadSubmitted Instance = new();
}

internal sealed class SubmitLeadValidator : AbstractValidator<SubmitLead>
{
    public SubmitLeadValidator()
    {
        RuleFor(x => x.Fields).Must(LeadDetails.IsValid);
        RuleFor(x => x.Source).IsInEnum();
        RuleFor(x => x.Consent).Equal(true);
        RuleFor(x => x.ConsentVersion).NotEmpty().MaximumLength(40);
        RuleFor(x => x.Trap).MaximumLength(200);
    }
}

internal sealed class SubmitLeadAuthorizer : AllowAnonymous<SubmitLead>;

internal sealed partial class SubmitLeadHandler(
    DatabaseSession session, AuditLog audit, IRequestContext request, IClock clock, LeadPolicy policy,
    ILogger<SubmitLeadHandler> logger)
    : ICommandHandler<SubmitLead, LeadSubmitted>
{
    /// <summary>One transaction-level advisory lock serializes submissions: the quota and the resubmission check are atomic.</summary>
    private const long SubmitLock = 0x5643_4c45_4144_0001;

    public async ValueTask<LeadSubmitted> Handle(SubmitLead command, CancellationToken cancellationToken)
    {
        if (command.Trap.Trim().Length > 0)
        {
            LogTrapped(logger);
            return LeadSubmitted.Instance;
        }
        var details = LeadDetails.Parse(command.Fields);
        var now = clock.UtcNow;
        await using (var lockCommand = session.Sql("SELECT pg_advisory_xact_lock($1)"))
        {
            lockCommand.Parameters.AddWithValue(SubmitLock);
            await lockCommand.ExecuteNonQueryAsync(cancellationToken).ConfigureAwait(false);
        }
        // The quota comes first, so that when it is reached a stored number and a new one get the same refusal.
        if (await RecentCountAsync(now, cancellationToken).ConfigureAwait(false) >= policy.HourlyQuota)
        {
            throw new VietstarException(ErrorCode.ResourceExhausted);
        }
        var consent = await LeadStore.CurrentConsentAsync(session, now, cancellationToken).ConfigureAwait(false);
        if (!string.Equals(consent.Version, command.ConsentVersion, StringComparison.Ordinal))
        {
            throw new VietstarException(ErrorCode.FailedPrecondition, "the consent wording has changed");
        }
        if (await IsResubmissionAsync(details, now, cancellationToken).ConfigureAwait(false))
        {
            return LeadSubmitted.Instance;
        }
        var id = UuidV7.New();
        await using (var insert = session.Sql(
            """
            INSERT INTO catalog_leads (
                id, name, phone, note, source, consent_version, consented_at, expires_at,
                zalo_status, version, created_at, updated_at
            ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'unchecked', 1, $7, $7)
            """))
        {
            insert.Parameters.AddWithValue(id);
            insert.Parameters.AddWithValue(details.Name);
            insert.Parameters.AddWithValue(details.Phone);
            insert.Parameters.AddWithValue(details.Note);
            insert.Parameters.AddWithValue(command.Source.Code());
            insert.Parameters.AddWithValue(consent.Version);
            insert.Parameters.AddWithValue(now);
            insert.Parameters.AddWithValue(now + policy.Retention);
            await insert.ExecuteNonQueryAsync(cancellationToken).ConfigureAwait(false);
        }
        await audit.AppendAsync(CatalogEvents.AuditLeadSubmitted, CatalogEvents.LeadResourceType, id, cancellationToken).ConfigureAwait(false);
        var aggregate = new AggregateRef(AggregateId.From(id), CatalogEvents.LeadResourceType, AggregateVersion.From(1));
        session.Events.Record(
            EventMetadata.Create(aggregate, CatalogEvents.LeadSubmitted, 1, request.Current, clock),
            new JsonObject { ["lead_id"] = id.ToString() });
        return LeadSubmitted.Instance;
    }

    private async Task<long> RecentCountAsync(DateTimeOffset now, CancellationToken cancellationToken)
    {
        await using var count = session.Sql("SELECT count(*) FROM catalog_leads WHERE created_at > $1");
        count.Parameters.AddWithValue(now - TimeSpan.FromHours(1));
        return (long)(await count.ExecuteScalarAsync(cancellationToken).ConfigureAwait(false) ?? 0L);
    }

    /// <summary>
    /// The same number with the same name and note (whitespace and case aside) within the resubmission window: a
    /// double click or a retry, not a new request. A different need from the same number is always kept.
    /// </summary>
    private async Task<bool> IsResubmissionAsync(LeadDetails details, DateTimeOffset now, CancellationToken cancellationToken)
    {
        if (policy.ResubmissionWindow <= TimeSpan.Zero)
        {
            return false;
        }
        await using var query = session.Sql(
            """
            SELECT EXISTS (
                SELECT 1 FROM catalog_leads
                WHERE phone = $1 AND created_at > $2
                  AND lower(regexp_replace(name, '\s+', ' ', 'g')) = lower(regexp_replace($3, '\s+', ' ', 'g'))
                  AND lower(regexp_replace(note, '\s+', ' ', 'g')) = lower(regexp_replace($4, '\s+', ' ', 'g')))
            """);
        query.Parameters.AddWithValue(details.Phone);
        query.Parameters.AddWithValue(now - policy.ResubmissionWindow);
        query.Parameters.AddWithValue(details.Name);
        query.Parameters.AddWithValue(details.Note);
        return (bool)(await query.ExecuteScalarAsync(cancellationToken).ConfigureAwait(false) ?? false);
    }

    [LoggerMessage(Level = LogLevel.Debug, Message = "website lead discarded: the hidden form field was filled")]
    private static partial void LogTrapped(ILogger logger);
}
