using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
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

    /// <summary>The Admin REST client, the provisioner and one outbox consumer per identity event type.</summary>
    public static void AddProvisioning(IServiceCollection services, KeycloakProvisioningOptions options)
    {
        var admin = options.Admin;
        services.AddHttpClient(HttpClientName, client => client.Timeout = options.RequestTimeout);
        services.AddSingleton(sp => new KeycloakAdminClient(sp.GetRequiredService<IHttpClientFactory>().CreateClient(HttpClientName), admin));
        services.AddSingleton(sp => new KeycloakProvisioner(
            sp.GetRequiredService<KeycloakAdminClient>(), options.Issuer, options.ActionsLinkLifespan, sp.GetRequiredService<ILogger<KeycloakProvisioner>>()));
        foreach (var eventType in IdentityEvents.All)
        {
            services.AddSingleton<IOutboxConsumer>(sp => new KeycloakProvisioningConsumer(eventType, sp.GetRequiredService<KeycloakProvisioner>()));
        }
    }
}
