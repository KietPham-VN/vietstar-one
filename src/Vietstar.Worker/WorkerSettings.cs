using Vietstar.Database;
using Vietstar.Hosting;
using Vietstar.Identity.Keycloak;
using Vietstar.Outbox;

namespace Vietstar.Worker;

/// <summary>Worker settings with the legacy variable names and defaults.</summary>
/// <remarks>
/// <see cref="Keycloak"/> is required in production: without it the identity events (new accounts, disable, sign-out
/// everywhere) would never reach Keycloak.
/// </remarks>
internal sealed record WorkerSettings(
    DatabaseOptions Database, OutboxWorkerOptions Outbox, TimeSpan CleanupInterval, TimeSpan Retention, KeycloakProvisioningOptions? Keycloak)
{
    public static WorkerSettings FromEnvironment()
    {
        var defaults = new OutboxWorkerOptions();
        var outbox = new OutboxWorkerOptions
        {
            BatchSize = HostSettings.Number("VIETSTAR_WORKER_BATCH_SIZE", defaults.BatchSize, 0),
            MaxConcurrency = HostSettings.Number("VIETSTAR_WORKER_CONCURRENCY", defaults.MaxConcurrency, 0),
            MaxAttempts = HostSettings.Number("VIETSTAR_WORKER_MAX_ATTEMPTS", defaults.MaxAttempts, 0),
            PollInterval = Milliseconds("VIETSTAR_WORKER_POLL_MS", defaults.PollInterval),
            LeaseDuration = Milliseconds("VIETSTAR_WORKER_LEASE_MS", defaults.LeaseDuration),
            RetryBase = Milliseconds("VIETSTAR_WORKER_RETRY_BASE_MS", defaults.RetryBase),
            RetryCap = Milliseconds("VIETSTAR_WORKER_RETRY_CAP_MS", defaults.RetryCap),
        };
        outbox.Validate();
        var cleanup = Milliseconds("VIETSTAR_RECEIPT_CLEANUP_MS", TimeSpan.FromMinutes(5));
        if (cleanup <= TimeSpan.Zero)
        {
            throw new InvalidOperationException("invalid VIETSTAR_RECEIPT_CLEANUP_MS");
        }
        var retentionHours = HostSettings.Number("VIETSTAR_OUTBOX_RETENTION_HOURS", 168, 1);
        var database = new DatabaseOptions
        {
            Url = Settings.Required("DATABASE_URL"),
            // Workers plus the cleanup loop and an operator margin, as the legacy pool.
            MaxPoolSize = Math.Min(outbox.MaxConcurrency, 64) + 2,
            ApplicationName = "vietstar-worker",
        };
        var keycloak = KeycloakProvisioningOptions.FromEnvironment(HostSettings.Environment() == HostEnvironment.Production);
        return new WorkerSettings(database, outbox, cleanup, TimeSpan.FromHours(retentionHours), keycloak);
    }

    private static TimeSpan Milliseconds(string name, TimeSpan defaultValue) =>
        TimeSpan.FromMilliseconds(HostSettings.Number(name, (int)Math.Min(int.MaxValue, defaultValue.TotalMilliseconds), 0));
}
