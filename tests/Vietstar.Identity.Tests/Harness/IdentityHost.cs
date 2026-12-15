using System.Net;
using System.Net.Sockets;
using System.Reflection;
using System.Security.Cryptography;
using Mediator;
using Microsoft.AspNetCore.Builder;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Npgsql;
using Vietstar.Application;
using Vietstar.Identity.Features.CreateUser;
using Vietstar.Identity.Maintenance;
using Vietstar.Identity.Sessions;
using Vietstar.Outbox;
using Vietstar.Server;
using Vietstar.SharedKernel;
using Vietstar.TestSupport;

namespace Vietstar.Identity.Tests.Harness;

/// <summary>A signed-in principal: the user, a live session and the context its requests carry.</summary>
public sealed record TestUser(Guid Id, string Username, Guid SessionId, SecretToken Token)
{
    public OperationContext Context => new OperationContext(RequestId.Generate(), CorrelationId.Generate(), null, Actor.Principal(PrincipalId.From(Id)))
        .WithSession(Vietstar.SharedKernel.SessionId.From(SessionId));
}

/// <summary>
/// The real server composition root on a fresh migrated database, optionally listening on loopback ports and
/// bound to a Keycloak test realm. Settings are environment variables read once while building, so builds are
/// serialized; the built hosts then run in parallel.
/// </summary>
public sealed class IdentityHost : IAsyncDisposable
{
    private static readonly SemaphoreSlim BuildLock = new(1, 1);
    private static readonly string[] Variables =
    [
        "DATABASE_URL", "VIETSTAR_ENVIRONMENT", "VIETSTAR_HTTP_ADDR", "VIETSTAR_GRPC_ADDR", "VIETSTAR_TRUSTED_ORIGINS", "VIETSTAR_INSECURE_DEV_COOKIES",
        "VIETSTAR_OIDC_AUTHORITY", "VIETSTAR_OIDC_METADATA_URL", "VIETSTAR_OIDC_CLIENT_ID", "VIETSTAR_OIDC_CLIENT_SECRET", "VIETSTAR_PUBLIC_URL",
        "VIETSTAR_OIDC_REQUIRE_HTTPS_METADATA", "VIETSTAR_KEYCLOAK_PROVISIONER_SECRET", "VIETSTAR_DATA_PROTECTION_KEY",
        "VIETSTAR_SESSION_IDLE_MINUTES", "VIETSTAR_SESSION_ABSOLUTE_HOURS", "VIETSTAR_GRPC_REFLECTION",
        "VIETSTAR_S3_ENDPOINT", "VIETSTAR_S3_BUCKET", "VIETSTAR_S3_ACCESS_KEY_ID", "VIETSTAR_S3_SECRET_ACCESS_KEY", "VIETSTAR_MEDIA_SWEEP",
    ];

    private IdentityHost(WebApplication app, TestDatabase database, int httpPort, int grpcPort, KeycloakRealm? realm)
    {
        App = app;
        Database = database;
        HttpPort = httpPort;
        GrpcPort = grpcPort;
        Realm = realm;
    }

    public WebApplication App { get; }
    public TestDatabase Database { get; }
    public int HttpPort { get; }
    public int GrpcPort { get; }
    public KeycloakRealm? Realm { get; }
    public Uri PublicUrl => new($"http://127.0.0.1:{HttpPort}");
    public string Origin => $"http://127.0.0.1:{HttpPort}";
    public IServiceProvider Services => App.Services;
    public TestUser Admin { get; private set; } = null!;

    public static Task<IdentityHost> StartAsync(CancellationToken cancellationToken) => StartAsync(null, null, cancellationToken);

    /// <summary>
    /// Builds and starts the server. With a realm it listens on loopback ports (Keycloak reaches the back-channel
    /// logout endpoint through host.docker.internal) and runs the OpenID Connect relying party.
    /// </summary>
    public static async Task<IdentityHost> StartAsync(
        KeycloakRealm? realm, IReadOnlyDictionary<string, string>? extra, CancellationToken cancellationToken, Action<WebApplicationBuilder>? configure = null,
        bool listen = false, bool bootstrap = true)
    {
        var database = await TestDatabase.CreateAsync(cancellationToken);
        var (httpPort, grpcPort) = realm is null ? (FreePort(), FreePort()) : (realm.AppPort, FreePort());
        var settings = new Dictionary<string, string>
        {
            ["DATABASE_URL"] = ToUrl(database.ConnectionString),
            ["VIETSTAR_HTTP_ADDR"] = $"127.0.0.1:{httpPort}",
            ["VIETSTAR_GRPC_ADDR"] = $"127.0.0.1:{grpcPort}",
            ["VIETSTAR_TRUSTED_ORIGINS"] = $"http://127.0.0.1:{httpPort}",
            ["VIETSTAR_DATA_PROTECTION_KEY"] = Convert.ToBase64String(RandomNumberGenerator.GetBytes(32)),
            // The server composes the catalog too: synthetic object storage, never contacted by these tests.
            ["VIETSTAR_S3_ENDPOINT"] = "http://127.0.0.1:1",
            ["VIETSTAR_S3_BUCKET"] = "unused",
            ["VIETSTAR_S3_ACCESS_KEY_ID"] = "unused",
            ["VIETSTAR_S3_SECRET_ACCESS_KEY"] = "unused",
            ["VIETSTAR_MEDIA_SWEEP"] = "0",
        };
        if (realm is not null)
        {
            settings["VIETSTAR_OIDC_AUTHORITY"] = realm.Issuer;
            settings["VIETSTAR_OIDC_CLIENT_ID"] = "vietstar-web";
            settings["VIETSTAR_OIDC_CLIENT_SECRET"] = realm.WebClientSecret;
            settings["VIETSTAR_PUBLIC_URL"] = $"http://127.0.0.1:{httpPort}";
            settings["VIETSTAR_OIDC_REQUIRE_HTTPS_METADATA"] = "0";
            settings["VIETSTAR_KEYCLOAK_PROVISIONER_SECRET"] = realm.ProvisionerSecret;
        }
        foreach (var (key, value) in extra ?? new Dictionary<string, string>())
        {
            settings[key] = value;
        }
        WebApplication app;
        await BuildLock.WaitAsync(cancellationToken);
        try
        {
            foreach (var name in Variables)
            {
                Environment.SetEnvironmentVariable(name, settings.GetValueOrDefault(name));
            }
            app = ServerApplication.Build([], builder =>
            {
                builder.Logging.SetMinimumLevel(LogLevel.Warning);
                configure?.Invoke(builder);
            });
        }
        finally
        {
            foreach (var name in Variables)
            {
                Environment.SetEnvironmentVariable(name, null);
            }
            BuildLock.Release();
        }
        var host = new IdentityHost(app, database, httpPort, grpcPort, realm);
        if (realm is not null || listen)
        {
            await app.StartAsync(cancellationToken);
            host._started = true;
        }
        else
        {
            await IdentityMaintenance.SyncPermissionsAsync(app.Services, cancellationToken);
        }
        if (bootstrap)
        {
            var outcome = await IdentityMaintenance.BootstrapAdminAsync(app.Services, "root.admin", "root.admin@example.vn", "Root Admin", null, cancellationToken);
            host.Admin = await host.SignInAsync(outcome.CreatedUserId!.Value, "root.admin", SessionKind.Browser, cancellationToken);
        }
        return host;
    }

    /// <summary>Sends one request in its own scope, as one inbound RPC would.</summary>
    public async Task<TResponse> SendAsync<TResponse>(IMessage request, OperationContext context, CancellationToken cancellationToken = default)
    {
        await using var scope = Services.CreateAsyncScope();
        scope.ServiceProvider.GetRequiredService<RequestContext>().Set(context);
        var sender = scope.ServiceProvider.GetRequiredService<ISender>();
        return request switch
        {
            IAppCommand<TResponse> command => await sender.Send(command, cancellationToken),
            IAppQuery<TResponse> query => await sender.Send(query, cancellationToken),
            _ => throw new ArgumentException("not an application request", nameof(request)),
        };
    }

    public Task<TResponse> SendAsync<TResponse>(IMessage request, TestUser user, CancellationToken cancellationToken = default) =>
        SendAsync<TResponse>(request, user.Context, cancellationToken);

    /// <summary>The error code a request fails with; fails the test if it succeeds.</summary>
    public async Task<ErrorCode> FailureAsync<TResponse>(IMessage request, TestUser user, CancellationToken cancellationToken = default)
    {
        var error = await Assert.ThrowsAsync<VietstarException>(() => SendAsync<TResponse>(request, user, cancellationToken));
        return error.Code;
    }

    /// <summary>Creates an account as the administrator, activates it as a first login would, and opens a session.</summary>
    public async Task<TestUser> UserAsync(string username, TestUser? by = null, CancellationToken cancellationToken = default)
    {
        var view = await SendAsync<Views.UserView>(new CreateUser(username, $"{username}@example.vn", username), by ?? Admin, cancellationToken);
        await ExecuteAsync("UPDATE identity_users SET status = 'active' WHERE id = $1 AND status = 'pending_activation'", cancellationToken, view.Id);
        return await SignInAsync(view.Id, username, SessionKind.Browser, cancellationToken);
    }

    /// <summary>Opens a session directly in the database (native bearer sign-in has no provider flow; see the report).</summary>
    public async Task<TestUser> SignInAsync(Guid user, string username, SessionKind kind, CancellationToken cancellationToken = default)
    {
        var token = SecretToken.Generate();
        var id = UuidV7.New();
        await ExecuteAsync("""
            INSERT INTO identity_sessions (id, user_id, token_hash, kind, created_at, last_seen_at, idle_expires_at, absolute_expires_at, user_agent)
            VALUES ($1, $2, $3, $4, clock_timestamp(), clock_timestamp(), clock_timestamp() + INTERVAL '30 minutes', clock_timestamp() + INTERVAL '12 hours', 'tests')
            """, cancellationToken, id, user, token.Digest(), kind == SessionKind.Browser ? "browser" : "native");
        return new TestUser(user, username, id, token);
    }

    public async Task<int> ExecuteAsync(string sql, CancellationToken cancellationToken, params object?[] parameters)
    {
        await using var connection = new NpgsqlConnection(Database.ConnectionString);
        await connection.OpenAsync(cancellationToken);
        await using var command = new NpgsqlCommand(sql, connection);
        foreach (var parameter in parameters)
        {
            command.Parameters.Add(new NpgsqlParameter { Value = parameter ?? DBNull.Value });
        }
        return await command.ExecuteNonQueryAsync(cancellationToken);
    }

    public async Task<T?> ScalarAsync<T>(string sql, CancellationToken cancellationToken, params object?[] parameters)
    {
        await using var connection = new NpgsqlConnection(Database.ConnectionString);
        await connection.OpenAsync(cancellationToken);
        await using var command = new NpgsqlCommand(sql, connection);
        foreach (var parameter in parameters)
        {
            command.Parameters.Add(new NpgsqlParameter { Value = parameter ?? DBNull.Value });
        }
        var value = await command.ExecuteScalarAsync(cancellationToken);
        return value is null or DBNull ? default : (T)value;
    }

    public Task<long> ActiveAdministratorsAsync(CancellationToken cancellationToken = default) =>
        IdentityMaintenance.ActiveAdministratorsAsync(Services, cancellationToken);

    /// <summary>
    /// Delivers pending outbox events to the registered consumers in aggregate order, as the outbox worker would,
    /// each in its own transaction. Events already delivered by this method are skipped.
    /// </summary>
    public async Task<int> DrainOutboxAsync(Func<ClaimedEvent, bool>? filter = null, CancellationToken cancellationToken = default)
    {
        var consumers = Services.GetServices<IOutboxConsumer>().ToList();
        var events = new List<ClaimedEvent>();
        await using (var connection = new NpgsqlConnection(Database.ConnectionString))
        {
            await connection.OpenAsync(cancellationToken);
            await using var command = new NpgsqlCommand("""
                SELECT event_id, aggregate_id, aggregate_type, aggregate_version, event_type, schema_version, payload::text,
                       correlation_id, causation_id, created_at
                FROM outbox_events ORDER BY aggregate_id, aggregate_version, event_id
                """, connection);
            await using var reader = await command.ExecuteReaderAsync(cancellationToken);
            while (await reader.ReadAsync(cancellationToken))
            {
                var claimed = new ClaimedEvent(reader.GetGuid(0), reader.GetGuid(1), reader.GetString(2), reader.GetInt64(3), reader.GetString(4),
                    reader.GetInt32(5), reader.GetString(6), reader.GetGuid(7), reader.IsDBNull(8) ? null : reader.GetGuid(8),
                    reader.GetFieldValue<DateTimeOffset>(9), 1);
                if (!_delivered.Contains(claimed.EventId) && (filter?.Invoke(claimed) ?? true))
                {
                    events.Add(claimed);
                }
            }
        }
        foreach (var claimed in events.OrderBy(static e => e.CreatedAt).ThenBy(static e => e.AggregateVersion).ThenBy(static e => e.EventId))
        {
            try
            {
                foreach (var consumer in consumers.Where(c => c.Subscription.EventType == claimed.EventType))
                {
                    await DeliverAsync(consumer, claimed, cancellationToken);
                }
            }
            catch (PermanentConsumerException)
            {
                // The worker dead-letters a permanent failure; it is not retried.
                _delivered.Add(claimed.EventId);
                throw;
            }
            _delivered.Add(claimed.EventId);
        }
        return events.Count;
    }

    private readonly HashSet<Guid> _delivered = [];
    private bool _started;

    /// <summary>One delivery attempt in its own transaction (the worker's DeliveryTransaction is internal to the outbox).</summary>
    public async Task DeliverAsync(IOutboxConsumer consumer, ClaimedEvent claimed, CancellationToken cancellationToken)
    {
        await using var connection = new NpgsqlConnection(Database.ConnectionString);
        await connection.OpenAsync(cancellationToken);
        await using var transaction = await connection.BeginTransactionAsync(cancellationToken);
        var delivery = (DeliveryTransaction)Activator.CreateInstance(
            typeof(DeliveryTransaction), BindingFlags.NonPublic | BindingFlags.Instance, null, [connection, transaction], null)!;
        await consumer.HandleAsync(claimed, delivery, cancellationToken);
        await transaction.CommitAsync(cancellationToken);
    }

    public async ValueTask DisposeAsync()
    {
        if (_started)
        {
            await App.StopAsync();
        }
        await App.DisposeAsync();
        await Database.DisposeAsync();
    }

    // Ports are handed out below the operating systems' ephemeral ranges (Linux 32768+, Windows 49152+), once each per
    // test run. A port the OS picked for "port 0" could be taken by another listener (a mail sink, a container port)
    // between this check and the host binding it, which failed CI with "address already in use".
    private static int _nextPort = 20_000 + Random.Shared.Next(0, 4_000);

    internal static int FreePort()
    {
        while (true)
        {
            var port = Interlocked.Increment(ref _nextPort);
            if (port >= 32_000)
            {
                throw new InvalidOperationException("no free test port below the ephemeral range");
            }
            try
            {
                using var listener = new TcpListener(IPAddress.Loopback, port);
                listener.Start();
                return port;
            }
            catch (SocketException)
            {
                // In use by something else on this machine: try the next one.
            }
        }
    }

    private static string ToUrl(string connectionString)
    {
        var b = new NpgsqlConnectionStringBuilder(connectionString);
        return $"postgres://{Uri.EscapeDataString(b.Username!)}:{Uri.EscapeDataString(b.Password!)}@{b.Host}:{b.Port}/{b.Database}";
    }
}
