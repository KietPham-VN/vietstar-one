using Microsoft.AspNetCore.Authentication.OpenIdConnect;
using Microsoft.IdentityModel.Protocols.OpenIdConnect;
using Vietstar.Identity;
using Vietstar.Identity.Sessions;

namespace Vietstar.Server.Identity;

/// <summary>
/// Composition of the identity module and its Keycloak backend-for-frontend. Without
/// <c>VIETSTAR_OIDC_AUTHORITY</c> (development only) the gRPC services run but nobody can sign in through Keycloak.
/// </summary>
internal static class IdentityServer
{
    public const string Scheme = "keycloak";

    public static IServiceCollection AddIdentityServer(this IServiceCollection services, bool production)
    {
        var oidc = OidcOptions.FromEnvironment(production);
        services.AddIdentityModule(Vietstar.Identity.Sessions.SessionOptions.FromEnvironment(), oidc);
        services.AddHostedService<PermissionCatalogSync>();
        if (oidc is null)
        {
            return services;
        }
        services.AddVietstarDataProtection(KeyRingKey.FromEnvironment(production));
        services.AddSingleton<ProviderTokenProtector>();
        services.AddHttpClient(OidcSessionRefresher.HttpClientName, client => client.Timeout = oidc.RequestTimeout);
        services.AddSingleton<OidcSessionRefresher>();
        services.AddSingleton<IIdentityProviderSessions>(sp => sp.GetRequiredService<OidcSessionRefresher>());
        services.AddSingleton<BackchannelLogout>();
        services.AddAuthentication().AddOpenIdConnect(Scheme, options => Configure(options, oidc));
        services.AddSingleton<OidcCallback>();
        return services;
    }

    private static void Configure(OpenIdConnectOptions options, OidcOptions oidc)
    {
        options.Authority = oidc.Issuer;
        options.MetadataAddress = (oidc.MetadataUrl ?? new Uri(oidc.Issuer + "/.well-known/openid-configuration")).AbsoluteUri;
        options.RequireHttpsMetadata = oidc.RequireHttpsMetadata;
        options.ClientId = oidc.ClientId;
        options.ClientSecret = oidc.ClientSecret;
        options.ResponseType = OpenIdConnectResponseType.Code;
        // Query response mode keeps the correlation cookies SameSite=Lax (form_post would need SameSite=None).
        options.ResponseMode = OpenIdConnectResponseMode.Query;
        options.UsePkce = true;
        options.Scope.Clear();
        options.Scope.Add("openid");
        options.CallbackPath = "/api/auth/callback";
        // RP-initiated and back-channel logout are endpoints of their own; the handler only signs in.
        options.SignedOutCallbackPath = "/api/auth/signed-out-unused";
        options.RemoteSignOutPath = "/api/auth/remote-signout-unused";
        options.SaveTokens = false;
        options.GetClaimsFromUserInfoEndpoint = false;
        options.MapInboundClaims = false;
        options.DisableTelemetry = true;
        options.BackchannelTimeout = oidc.RequestTimeout;
        options.RemoteAuthenticationTimeout = TimeSpan.FromMinutes(15);
        options.TokenValidationParameters.ValidIssuer = oidc.Issuer;
        options.TokenValidationParameters.ValidAudience = oidc.ClientId;
        options.TokenValidationParameters.ClockSkew = TimeSpan.FromSeconds(30);
        var secure = oidc.PublicUrl.Scheme == Uri.UriSchemeHttps;
        foreach (var cookie in new CookieBuilder[] { options.CorrelationCookie, options.NonceCookie })
        {
            cookie.Path = "/";
            cookie.SameSite = SameSiteMode.Lax;
            cookie.HttpOnly = true;
            cookie.SecurePolicy = secure ? CookieSecurePolicy.Always : CookieSecurePolicy.SameAsRequest;
        }
        // __Host- requires Secure, Path=/ and no Domain; plain-HTTP development uses unprefixed names.
        options.CorrelationCookie.Name = secure ? "__Host-vietstar_oidc_state." : "vietstar_oidc_state.";
        options.NonceCookie.Name = secure ? "__Host-vietstar_oidc_nonce." : "vietstar_oidc_nonce.";
        options.Events = new OpenIdConnectEvents
        {
            OnRedirectToIdentityProvider = static context =>
            {
                if (context.Properties.Items.TryGetValue(AuthEndpoints.KeycloakActionItem, out var action) && action is not null)
                {
                    context.ProtocolMessage.SetParameter("kc_action", action);
                }
                context.Response.Headers.CacheControl = "no-store";
                return Task.CompletedTask;
            },
            OnTokenValidated = static context => context.HttpContext.RequestServices.GetRequiredService<OidcCallback>().CompleteAsync(context),
            OnRemoteFailure = static context => OidcCallback.FailAsync(context),
            OnAccessDenied = static context => OidcCallback.DeniedAsync(context),
        };
    }

    public static WebApplication MapIdentityEndpoints(this WebApplication app)
    {
        ArgumentNullException.ThrowIfNull(app);
        if (app.Services.GetService<OidcOptions>() is null)
        {
            return app;
        }
        // Only the auth endpoints see the authentication middleware; gRPC and everything else never redirect.
        app.UseWhen(static http => http.Request.Path.StartsWithSegments("/api/auth/callback", StringComparison.Ordinal), static branch => branch.UseAuthentication());
        AuthEndpoints.Map(app);
        return app;
    }
}

/// <summary>Keeps the permission catalog and the Administrator role in step with the source at start-up.</summary>
internal sealed partial class PermissionCatalogSync(IServiceProvider services, ILogger<PermissionCatalogSync> logger) : IHostedService
{
    public async Task StartAsync(CancellationToken cancellationToken)
    {
        var report = await Vietstar.Identity.Maintenance.IdentityMaintenance.SyncPermissionsAsync(services, cancellationToken).ConfigureAwait(false);
        Log(logger, report.Upserted, report.Deprecated, report.Revived);
    }

    public Task StopAsync(CancellationToken cancellationToken) => Task.CompletedTask;

    [LoggerMessage(Level = LogLevel.Information, Message = "permission catalog synchronized: {Upserted} upserted, {Deprecated} deprecated, {Revived} revived")]
    private static partial void Log(ILogger logger, long upserted, long deprecated, long revived);
}
