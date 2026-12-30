using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Http.Resilience;
using Microsoft.Extensions.Logging;
using Polly;
using Vietstar.Identity.Sessions;
using Vietstar.Outbox;

namespace Vietstar.Identity.Keycloak;

internal static class KeycloakRegistration
{
    public const string HttpClientName = "vietstar-keycloak-admin";

    /// <summary>Registers provisioning when the provisioner credentials are configured; otherwise identity events wait in the outbox.</summary>
    public static void AddKeycloak(IServiceCollection services, OidcOptions oidc)
    {
        services.AddSingleton(oidc);
        if (oidc.Provisioning is { } provisioning)
        {
            AddProvisioning(services, provisioning);
        }
    }

    /// <summary>
    /// A read that failed at once (a refused or reset connection, 5xx, 408, 429) is sent up to twice more, within the
    /// client's own timeout: a call never takes longer than without retries, and one that hangs is not repeated. Every
    /// other request is sent once. Keycloak may have acted on a write whose answer was lost, and a repeated one would
    /// mail the account again or fail on its own first attempt; the outbox delivers the event again instead and looks
    /// the account up first. The token request reads too: client credentials create nothing at Keycloak.
    /// </summary>
    private static HttpRetryStrategyOptions RetryReads(Uri token)
    {
        var transient = new HttpRetryStrategyOptions().ShouldHandle;
        return new HttpRetryStrategyOptions
        {
            MaxRetryAttempts = 2,
            Delay = TimeSpan.FromMilliseconds(200),
            BackoffType = DelayBackoffType.Exponential,
            UseJitter = true,
            // A long Retry-After would hold the delivery's transaction open: the outbox waits instead.
            ShouldRetryAfterHeader = false,
            ShouldHandle = attempt => attempt.Context.GetRequestMessage() is { } request && (request.Method == HttpMethod.Get || request.RequestUri == token)
                ? transient(attempt)
                : PredicateResult.False(),
        };
    }

    /// <summary>The Admin REST client, the provisioner and one outbox consumer per identity event type.</summary>
    public static void AddProvisioning(IServiceCollection services, KeycloakProvisioningOptions options)
    {
        var admin = options.Admin;
        services.AddHttpClient(HttpClientName, client => client.Timeout = options.RequestTimeout)
            .AddResilienceHandler("reads", pipeline => pipeline.AddRetry(RetryReads(admin.Token)));
        services.AddSingleton(sp => new KeycloakAdminClient(sp.GetRequiredService<IHttpClientFactory>().CreateClient(HttpClientName), admin));
        services.AddSingleton(sp => new KeycloakProvisioner(
            sp.GetRequiredService<KeycloakAdminClient>(), options.Issuer, options.ActionsLinkLifespan, sp.GetRequiredService<ILogger<KeycloakProvisioner>>()));
        foreach (var eventType in IdentityEvents.All)
        {
            services.AddSingleton<IOutboxConsumer>(sp => new KeycloakProvisioningConsumer(eventType, sp.GetRequiredService<KeycloakProvisioner>()));
        }
    }
}
