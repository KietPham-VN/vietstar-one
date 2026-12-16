using Vietstar.Outbox;

namespace Vietstar.Identity.Maintenance;

/// <summary>
/// The worker's identity housekeeping on the cleanup interval (legacy <c>remove_expired_identity_records</c>): ended
/// sessions and expired logout-token records, at most 1000 rows of each kind per pass.
/// </summary>
public sealed class IdentityHousekeeping(IServiceProvider services) : IHousekeepingTask
{
    public string Name => "identity";

    public async Task<long> RunAsync(CancellationToken cancellationToken)
    {
        var report = await IdentityMaintenance.CleanupAsync(services, 1000, cancellationToken).ConfigureAwait(false);
        return report.Sessions + report.LogoutTokens;
    }
}
