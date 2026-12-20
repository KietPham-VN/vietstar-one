using Mediator;
using Vietstar.Application;
using Vietstar.Catalog.Persistence;
using Vietstar.Catalog.Views;
using Vietstar.Database;
using Vietstar.SharedKernel;

namespace Vietstar.Catalog.Features.GetLeadConsent;

/// <summary>The consent wording the website's contact form shows now, with its version.</summary>
public sealed record GetLeadConsent : IAppQuery<LeadConsentView>
{
    static string IAppQuery<LeadConsentView>.Name => "catalog.lead.consent";
}

internal sealed class GetLeadConsentAuthorizer : AllowAnonymous<GetLeadConsent>;

internal sealed class GetLeadConsentHandler(DatabaseSession session, IClock clock) : IQueryHandler<GetLeadConsent, LeadConsentView>
{
    public async ValueTask<LeadConsentView> Handle(GetLeadConsent query, CancellationToken cancellationToken) =>
        await LeadStore.CurrentConsentAsync(session, clock.UtcNow, cancellationToken).ConfigureAwait(false);
}
