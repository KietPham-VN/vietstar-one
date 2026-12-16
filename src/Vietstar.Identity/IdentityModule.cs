using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Vietstar.Application;
using Vietstar.Database;
using Vietstar.Identity.Access;
using Vietstar.Identity.Features;
using Vietstar.Identity.Persistence;
using Vietstar.Identity.Sessions;

namespace Vietstar.Identity;

/// <summary>Composition of the identity module. The composition root also registers Mediator and the database.</summary>
public static class IdentityModule
{
    /// <summary>
    /// Registers the identity use cases, the central access control for every module, application sessions and,
    /// when <paramref name="oidc"/> is set, the Keycloak relying party, token refresh and provisioning consumers.
    /// </summary>
    public static IServiceCollection AddIdentityModule(this IServiceCollection services, SessionOptions sessions, OidcOptions? oidc = null)
    {
        ArgumentNullException.ThrowIfNull(services);
        ArgumentNullException.ThrowIfNull(sessions);
        services.AddModuleDbContext<IdentityDbContext>();
        services.AddApplicationModule(typeof(IdentityModule).Assembly);
        services.AddSingleton(sessions.Validate());
        services.TryAddSingleton<IScopeRegistry, GlobalScopeOnly>();
        services.AddScoped<IdentityAccess>();
        services.AddScoped<IAccessControl, AccessControl>();
        services.AddSingleton<ProviderSessionStore>();
        services.AddSingleton<ISessionAuthenticator>(sp => new SessionAuthenticator(
            sp.GetRequiredService<Npgsql.NpgsqlDataSource>(), sp.GetRequiredService<SessionOptions>(), sp.GetService<IIdentityProviderSessions>()));
        if (oidc is not null)
        {
            Keycloak.KeycloakRegistration.AddKeycloak(services, oidc);
        }
        return services;
    }

    /// <summary>
    /// Keycloak provisioning for hosts without the relying party (worker, admin CLI): the Admin REST client, the
    /// provisioner and the outbox consumers of the identity events.
    /// </summary>
    public static IServiceCollection AddIdentityProvisioning(this IServiceCollection services, Keycloak.KeycloakProvisioningOptions options)
    {
        ArgumentNullException.ThrowIfNull(services);
        ArgumentNullException.ThrowIfNull(options);
        Keycloak.KeycloakRegistration.AddProvisioning(services, options);
        return services;
    }
}
