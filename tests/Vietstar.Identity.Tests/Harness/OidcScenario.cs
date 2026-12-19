using System.Text;
using System.Text.Json.Nodes;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.DependencyInjection;
using Vietstar.Identity.Features.CreateUser;
using Vietstar.Identity.Sessions;
using Vietstar.Identity.Views;
using Vietstar.Server.Identity;

namespace Vietstar.Identity.Tests.Harness;

/// <summary>A test realm on the real Keycloak plus a listening server bound to it.</summary>
// S3453: the private constructor is reached through the static async factory below.
#pragma warning disable S3453
public sealed class OidcScenario : IAsyncDisposable
#pragma warning restore S3453
{
    private OidcScenario(KeycloakRealm realm, IdentityHost host, KeycloakFault fault, LogoutTokenRecorder recorder)
    {
        Realm = realm;
        Host = host;
        Fault = fault;
        Recorder = recorder;
    }

    public KeycloakRealm Realm { get; }
    public IdentityHost Host { get; }
    public KeycloakFault Fault { get; }
    public LogoutTokenRecorder Recorder { get; }

    public static async Task<OidcScenario> StartAsync(CancellationToken cancellationToken)
    {
        var realm = await KeycloakRealm.CreateAsync(cancellationToken);
        var fault = new KeycloakFault();
        var recorder = new LogoutTokenRecorder();
        var host = await IdentityHost.StartAsync(realm, null, cancellationToken, builder =>
        {
            builder.Services.AddSingleton(fault);
            builder.Services.AddTransient<FaultHandler>();
            builder.Services.AddHttpClient(OidcSessionRefresher.HttpClientName).AddHttpMessageHandler<FaultHandler>();
            builder.Services.AddSingleton(recorder);
            builder.Services.AddSingleton<IStartupFilter, RecorderStartupFilter>();
        });
        return new OidcScenario(realm, host, fault, recorder);
    }

    /// <summary>Creates the business account, provisions it through the outbox and makes it usable for password sign-in.</summary>
    public async Task<(Guid UserId, string Subject)> ProvisionAsync(string username, string password, CancellationToken cancellationToken)
    {
        var user = await Host.SendAsync<UserView>(new CreateUser(username, $"{username}@example.vn", username), Host.Admin, cancellationToken);
        await Host.DrainOutboxAsync(e => e.AggregateId == user.Id, cancellationToken);
        var subject = await SubjectAsync(user.Id, cancellationToken);
        await Realm.ActivateAsync(subject, password, cancellationToken);
        return (user.Id, subject);
    }

    public async Task<string> SubjectAsync(Guid user, CancellationToken cancellationToken) =>
        await Host.ScalarAsync<string>("SELECT subject FROM identity_external_identities WHERE user_id = $1", cancellationToken, user)
        ?? throw new InvalidOperationException("the account was not provisioned");

    /// <summary>The application session the browser holds, as a test principal.</summary>
    public async Task<TestUser> SessionOfAsync(Browser browser, Guid user, CancellationToken cancellationToken)
    {
        var token = SecretToken.Parse(browser.Cookie(Host.PublicUrl, "__Host-vietstar_session")) ?? throw new InvalidOperationException("no session cookie");
        var id = await Host.ScalarAsync<Guid>("SELECT id FROM identity_sessions WHERE token_hash = $1", cancellationToken, token.Digest());
        return new TestUser(user, "", id, token);
    }

    public async ValueTask DisposeAsync()
    {
        await Host.DisposeAsync();
        await Realm.DisposeAsync();
    }
}

/// <summary>Makes the token endpoint unreachable for the session refresher, as a network failure would.</summary>
public sealed class KeycloakFault
{
    private volatile bool _down;

    public bool Down { get => _down; set => _down = value; }
}

public sealed class FaultHandler(KeycloakFault fault) : DelegatingHandler
{
    protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken) =>
        fault.Down ? throw new HttpRequestException("connection refused (simulated)") : base.SendAsync(request, cancellationToken);
}

/// <summary>Keeps the raw back-channel logout requests Keycloak sends, so a test can replay one.</summary>
public sealed class LogoutTokenRecorder
{
    private readonly List<string> _bodies = [];

    public IReadOnlyList<string> Bodies { get { lock (_bodies) { return [.. _bodies]; } } }

    public void Add(string body)
    {
        lock (_bodies)
        {
            _bodies.Add(body);
        }
    }
}

internal sealed class RecorderStartupFilter(LogoutTokenRecorder recorder) : IStartupFilter
{
    public Action<IApplicationBuilder> Configure(Action<IApplicationBuilder> next) => app =>
    {
        app.Use(async (context, following) =>
        {
            if (HttpMethods.IsPost(context.Request.Method) && context.Request.Path == "/api/auth/backchannel-logout")
            {
                context.Request.EnableBuffering();
                using var reader = new StreamReader(context.Request.Body, Encoding.UTF8, leaveOpen: true);
                recorder.Add(await reader.ReadToEndAsync(context.RequestAborted));
                context.Request.Body.Position = 0;
            }
            await following(context);
        });
        next(app);
    };
}

internal static class Json
{
    public static JsonObject Obj(params (string Key, JsonNode? Value)[] members)
    {
        var json = new JsonObject();
        foreach (var (key, value) in members)
        {
            json[key] = value;
        }
        return json;
    }
}
