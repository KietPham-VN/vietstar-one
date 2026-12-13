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
        if (oidc.ProvisionerClientSecret is not { Length: > 0 } secret)
        {
            return;
        }
        var (server, realm) = oidc.KeycloakRealm;
        var admin = new KeycloakAdminOptions(server, realm, oidc.ProvisionerClientId, secret, oidc.RequestTimeout);
        services.AddHttpClient(HttpClientName, client => client.Timeout = oidc.RequestTimeout);
        services.AddSingleton(sp => new KeycloakAdminClient(sp.GetRequiredService<IHttpClientFactory>().CreateClient(HttpClientName), admin));
        services.AddSingleton(sp => new KeycloakProvisioner(
            sp.GetRequiredService<KeycloakAdminClient>(), oidc.Issuer, oidc.ActionsLinkLifespan, sp.GetRequiredService<ILogger<KeycloakProvisioner>>()));
        foreach (var eventType in IdentityEvents.All)
        {
            services.AddSingleton<IOutboxConsumer>(sp => new KeycloakProvisioningConsumer(eventType, sp.GetRequiredService<KeycloakProvisioner>()));
        }
    }
}
