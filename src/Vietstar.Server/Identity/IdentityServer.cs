using Microsoft.AspNetCore.Authentication;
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
    public const string NoneScheme = "vietstar-none";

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
        // The OpenID Connect handler must never be the default scheme. With it as the only scheme, ASP.NET Core picks
        // it implicitly as the default, the automatically added authentication middleware authenticates every request
        // with it, and its unset sign-in scheme resolves back to itself: endless recursion (stack overflow). A
        // non-authenticating default scheme keeps every request, gRPC included, anonymous to the middleware; sessions
        // are resolved by CallerAuthenticator only.
        services.AddAuthentication(options =>
            {
                options.AddScheme<NoAuthenticationHandler>(NoneScheme, null);
                options.DefaultScheme = NoneScheme;
            })
            .AddOpenIdConnect(Scheme, options =>
            {
                Configure(options, oidc);
                options.SignInScheme = NoneScheme;
            });
        services.AddSingleton<OidcCallback>();
        return services;
    }

    private static void Configure(OpenIdConnectOptions options, OidcOptions oidc)
    {
        options.Authority = oidc.Issuer;
        options.MetadataAddress = oidc.EffectiveMetadataUrl.AbsoluteUri;
        // OidcOptions.Validate allows plain HTTP only to a container alias on the internal network (or in development).
        options.RequireHttpsMetadata = oidc.EffectiveMetadataUrl.Scheme == Uri.UriSchemeHttps;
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
        // The configured public origin, never the request's scheme or Host: behind the edge the server sees plain HTTP,
        // and a client-supplied Host must not shape the redirect URI. The handler keeps this value for the code redemption.
        var callback = new Uri(oidc.PublicUrl, options.CallbackPath.Value).AbsoluteUri;
        options.Events = new OpenIdConnectEvents
        {
            OnRedirectToIdentityProvider = context =>
            {
                context.ProtocolMessage.RedirectUri = callback;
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
        // The authentication middleware WebApplication adds lets the OpenID Connect handler take /api/auth/callback; every
        // other request meets only the non-authenticating default scheme, so gRPC and the rest never redirect.
        AuthEndpoints.Map(app);
        return app;
    }
}

/// <summary>
/// The default scheme: authenticates nobody and never redirects (401/403). The OpenID Connect handler names it as its
/// sign-in scheme, which is never reached because the callback always completes the response itself.
/// </summary>
internal sealed class NoAuthenticationHandler : IAuthenticationHandler
{
    private HttpContext? _context;

    public Task InitializeAsync(AuthenticationScheme scheme, HttpContext context)
    {
        _context = context;
        return Task.CompletedTask;
    }

    public Task<AuthenticateResult> AuthenticateAsync() => Task.FromResult(AuthenticateResult.NoResult());

    public Task ChallengeAsync(AuthenticationProperties? properties)
    {
        _context!.Response.StatusCode = StatusCodes.Status401Unauthorized;
        return Task.CompletedTask;
    }

    public Task ForbidAsync(AuthenticationProperties? properties)
    {
        _context!.Response.StatusCode = StatusCodes.Status403Forbidden;
        return Task.CompletedTask;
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
