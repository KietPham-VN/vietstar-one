using System.Collections.Concurrent;
using System.Text.Json.Nodes;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting.Server;
using Microsoft.AspNetCore.Hosting.Server.Features;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;

namespace Vietstar.Identity.Tests.Harness;

/// <summary>How the next request of a kind fails.</summary>
public enum Fault
{
    /// <summary>503, nothing done.</summary>
    Unavailable,

    /// <summary>The connection is reset, nothing done.</summary>
    Reset,

    /// <summary>The request is carried out and never answered: the caller times out not knowing.</summary>
    CommitThenHang,
}

/// <summary>
/// The few Keycloak Admin REST calls the provisioner makes, over a real socket, failing on demand. The real Keycloak
/// cannot be told to act and then lose its answer; what an undisturbed Keycloak does is tested on the real one.
/// </summary>
public sealed class FailingKeycloak : IAsyncDisposable
{
    private readonly WebApplication _app;
    private readonly ConcurrentDictionary<string, ConcurrentQueue<Fault>> _faults = new();
    private readonly ConcurrentQueue<string> _requests = new();
    private readonly ConcurrentDictionary<string, JsonNode> _users = new();

    private FailingKeycloak(WebApplication app) => _app = app;

    /// <summary>The issuer of the realm it plays.</summary>
    public string Authority { get; private set; } = string.Empty;

    /// <summary>Accounts created.</summary>
    public int Users => _users.Count;

    public static async Task<FailingKeycloak> StartAsync(CancellationToken cancellationToken)
    {
        var builder = WebApplication.CreateSlimBuilder();
        builder.Logging.ClearProviders();
        var app = builder.Build();
        app.Urls.Add("http://127.0.0.1:0");
        var keycloak = new FailingKeycloak(app);
        app.MapPost("/realms/r/protocol/openid-connect/token", http => keycloak.AnswerAsync(http, "token", () => """{"access_token":"t","expires_in":300}"""));
        app.MapGet("/admin/realms/r/users", http => keycloak.AnswerAsync(http, "find", () => $"[{string.Join(',', keycloak._users.Values)}]"));
        app.MapPost("/admin/realms/r/users", keycloak.CreateAsync);
        app.MapPut("/admin/realms/r/users/{id}/execute-actions-email", (string id, HttpContext http) => keycloak.ActOnAsync(id, http, "email"));
        app.MapPost("/admin/realms/r/users/{id}/logout", (string id, HttpContext http) => keycloak.ActOnAsync(id, http, "logout"));
        await app.StartAsync(cancellationToken);
        keycloak.Authority = app.Services.GetRequiredService<IServer>().Features.Get<IServerAddressesFeature>()!.Addresses.Single() + "/realms/r";
        return keycloak;
    }

    /// <summary>The next requests of <paramref name="kind"/> fail so, in order; then they succeed again.</summary>
    public void Fail(string kind, params Fault[] faults)
    {
        foreach (var fault in faults)
        {
            _faults.GetOrAdd(kind, static _ => new()).Enqueue(fault);
        }
    }

    /// <summary>How many requests of the kind arrived.</summary>
    public int Count(string kind) => _requests.Count(r => r == kind);

    /// <summary>Forgets the requests counted so far.</summary>
    public void Forget() => _requests.Clear();

    private async Task CreateAsync(HttpContext http)
    {
        var user = (await JsonNode.ParseAsync(http.Request.Body, cancellationToken: http.RequestAborted))!;
        await AnswerAsync(http, "create", () =>
        {
            var id = Guid.NewGuid().ToString();
            user["id"] = id;
            _users[id] = user;
            http.Response.Headers.Location = $"{http.Request.Scheme}://{http.Request.Host}{http.Request.Path}/{id}";
            return null;
        });
    }

    /// <summary>What Keycloak does for an account it has; another identifier fails the test instead of passing unseen.</summary>
    private Task ActOnAsync(string id, HttpContext http, string kind) =>
        AnswerAsync(http, kind, () => _users.ContainsKey(id) ? null : throw new BadHttpRequestException($"no account {id}", StatusCodes.Status404NotFound));

    private async Task AnswerAsync(HttpContext http, string kind, Func<string?> act)
    {
        _requests.Enqueue(kind);
        Fault? fault = _faults.TryGetValue(kind, out var queue) && queue.TryDequeue(out var next) ? next : null;
        if (fault is Fault.Unavailable)
        {
            http.Response.StatusCode = StatusCodes.Status503ServiceUnavailable;
            return;
        }
        if (fault is Fault.Reset)
        {
            http.Abort();
            return;
        }
        var body = act();
        if (fault is Fault.CommitThenHang)
        {
            await Task.Delay(Timeout.Infinite, http.RequestAborted).ContinueWith(static _ => { }, TaskScheduler.Default);
            return;
        }
        http.Response.StatusCode = body is null ? StatusCodes.Status204NoContent : StatusCodes.Status200OK;
        if (body is not null)
        {
            http.Response.ContentType = "application/json";
            await http.Response.WriteAsync(body, http.RequestAborted);
        }
    }

    public ValueTask DisposeAsync() => _app.DisposeAsync();
}
