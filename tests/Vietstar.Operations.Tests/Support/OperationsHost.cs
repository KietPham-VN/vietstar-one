using System.Globalization;
using System.Net;
using System.Net.Sockets;
using Mediator;
using Microsoft.AspNetCore.Builder;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Microsoft.Extensions.Logging;
using Npgsql;
using Vietstar.Application;
using Vietstar.Identity.Maintenance;
using Vietstar.Identity.Sessions;
using Vietstar.Server;
using Vietstar.SharedKernel;
using Vietstar.TestSupport;

namespace Vietstar.Operations.Tests.Support;

/// <summary>A clock the test moves.</summary>
public sealed class TestClock : IClock
{
    private long _ticks = new DateTimeOffset(2026, 12, 20, 1, 0, 0, TimeSpan.Zero).UtcTicks;

    public DateTimeOffset UtcNow => new(Interlocked.Read(ref _ticks), TimeSpan.Zero);

    public void Set(DateTimeOffset now) => Interlocked.Exchange(ref _ticks, now.UtcTicks);

    public void Advance(TimeSpan by) => Interlocked.Add(ref _ticks, by.Ticks);
}

/// <summary>
/// The server's own composition (<see cref="ServerApplication.Build"/>) over a fresh migrated database, with the
/// identity module's policy replaced by <see cref="ScopedAccessControl"/> unless <c>realPolicy</c> is set, and a
/// <see cref="TestClock"/>. Requests are sent through the container as one inbound RPC would send them.
/// </summary>
// S3453: the private constructor is reached through the static async factory below.
#pragma warning disable S3453
public sealed class OperationsHost : IAsyncDisposable
#pragma warning restore S3453
{
    private static readonly SemaphoreSlim BuildGate = new(1, 1);

    private static readonly Dictionary<string, string?> Settings = new(StringComparer.Ordinal)
    {
        // The server also composes the catalog: synthetic object storage, never contacted by these tests.
        ["VIETSTAR_S3_ENDPOINT"] = "http://127.0.0.1:1",
        ["VIETSTAR_S3_REGION"] = "garage",
        ["VIETSTAR_S3_BUCKET"] = "unused",
        ["VIETSTAR_S3_ACCESS_KEY_ID"] = "unused",
        ["VIETSTAR_S3_SECRET_ACCESS_KEY"] = "unused",
        ["VIETSTAR_MEDIA_SWEEP"] = "0",
        ["VIETSTAR_GRPC_ADDR"] = null,
        ["VIETSTAR_HTTP_ADDR"] = null,
        ["VIETSTAR_PUBLIC_URL"] = null,
    };

    private int _users;

    private OperationsHost(TestDatabase database, WebApplication app, PrincipalId admin, Guid? adminSession)
    {
        Database = database;
        App = app;
        AdminId = admin;
        AdminSession = adminSession;
    }

    public TestDatabase Database { get; }
    public WebApplication App { get; }
    public IServiceProvider Services => App.Services;
    public PrincipalId AdminId { get; }

    /// <summary>The administrator's live session under the real policy; none under <see cref="ScopedAccessControl"/>.</summary>
    public Guid? AdminSession { get; }

    /// <summary>A Global holder of every operations permission (the bootstrapped administrator under the real policy).</summary>
    public Actor Admin => Actor.Principal(AdminId);

    public ScopedAccessControl Access => Services.GetRequiredService<ScopedAccessControl>();
    public TestClock Clock => Services.GetRequiredService<TestClock>();

    /// <summary>The gRPC-Web listener when started with <c>listen</c>.</summary>
    public Uri? HttpAddress { get; private set; }

    private bool _started;

    /// <summary>
    /// Builds the server over a fresh database. With <paramref name="realPolicy"/> the identity module authorizes;
    /// with <paramref name="listen"/> the server also serves gRPC-Web on a free loopback port.
    /// </summary>
    public static async Task<OperationsHost> StartAsync(bool realPolicy = false, bool listen = false, Action<IServiceCollection>? services = null)
    {
        var cancellationToken = TestContext.Current.CancellationToken;
        var database = await TestDatabase.CreateAsync(cancellationToken).ConfigureAwait(false);
        var admin = PrincipalId.Generate();
        WebApplication app;
        var httpPort = 0;
        await BuildGate.WaitAsync(cancellationToken).ConfigureAwait(false);
        try
        {
            Environment.SetEnvironmentVariable("DATABASE_URL", Url(database.ConnectionString));
            foreach (var (name, value) in Settings)
            {
                Environment.SetEnvironmentVariable(name, value);
            }
            httpPort = listen ? FreePort() : 0;
            if (listen)
            {
                Environment.SetEnvironmentVariable("VIETSTAR_GRPC_ADDR", $"127.0.0.1:{FreePort()}");
                Environment.SetEnvironmentVariable("VIETSTAR_HTTP_ADDR", $"127.0.0.1:{httpPort}");
            }
            app = ServerApplication.Build([], builder =>
            {
                builder.Logging.ClearProviders();
                builder.Logging.SetMinimumLevel(LogLevel.Warning);
                var clock = new TestClock();
                builder.Services.AddSingleton(clock);
                builder.Services.Replace(ServiceDescriptor.Singleton<IClock>(clock));
                if (!realPolicy)
                {
                    var access = new ScopedAccessControl();
                    access.Grant(admin, AccessScope.Global, [.. OperationsPermissions.All]);
                    builder.Services.AddSingleton(access);
                    builder.Services.AddSingleton<IAccessControl>(access);
                }
                services?.Invoke(builder.Services);
            });
        }
        finally
        {
            BuildGate.Release();
        }
        OperationsHost host;
        if (!realPolicy)
        {
            host = new OperationsHost(database, app, admin, null);
            await host.AddUserAsync(admin, "root.admin").ConfigureAwait(false);
        }
        else
        {
            // The real identity policy: the catalog is synchronized and the first administrator bootstrapped, as
            // vietstar-admin does on a new database, and the administrator signs in.
            var outcome = await IdentityMaintenance.BootstrapAdminAsync(app.Services, "root.admin", "root.admin@example.vn", "Root Admin", null, cancellationToken)
                .ConfigureAwait(false);
            var administrator = PrincipalId.From(outcome.CreatedUserId!.Value);
            var (session, token) = await SignInAsync(database, administrator).ConfigureAwait(false);
            host = new OperationsHost(database, app, administrator, session) { AdminToken = token };
        }
        if (listen)
        {
            await app.StartAsync(cancellationToken).ConfigureAwait(false);
            host._started = true;
            host.HttpAddress = new Uri($"http://127.0.0.1:{httpPort}");
        }
        return host;
    }

    /// <summary>The administrator's session token under the real policy (the browser's cookie value).</summary>
    public SecretToken? AdminToken { get; private init; }

    /// <summary>Opens a live browser session for a user directly in the database, as a completed sign-in would.</summary>
    public async Task<Guid> SessionAsync(PrincipalId user) => (await SignInAsync(Database, user).ConfigureAwait(false)).Session;

    private static async Task<(Guid Session, SecretToken Token)> SignInAsync(TestDatabase database, PrincipalId user)
    {
        var id = UuidV7.New();
        var token = SecretToken.Generate();
        await using var connection = new NpgsqlConnection(database.ConnectionString);
        await connection.OpenAsync().ConfigureAwait(false);
        await using var command = new NpgsqlCommand(
            """
            INSERT INTO identity_sessions (id, user_id, token_hash, kind, created_at, last_seen_at, idle_expires_at, absolute_expires_at, user_agent)
            VALUES ($1, $2, $3, 'browser', clock_timestamp(), clock_timestamp(),
                    clock_timestamp() + INTERVAL '30 minutes', clock_timestamp() + INTERVAL '12 hours', 'tests')
            """, connection);
        command.Parameters.AddWithValue(id);
        command.Parameters.AddWithValue(user.Value);
        command.Parameters.AddWithValue(token.Digest());
        await command.ExecuteNonQueryAsync().ConfigureAwait(false);
        return (id, token);
    }

    /// <summary>A staff user row only, for the real policy (grants then come from the identity module).</summary>
    public async Task<PrincipalId> UserAsync(string username)
    {
        var principal = PrincipalId.Generate();
        await AddUserAsync(principal, username).ConfigureAwait(false);
        return principal;
    }

    /// <summary>A staff principal with an identity user row and no grant yet.</summary>
    public async Task<Actor> StaffAsync(string username)
    {
        var principal = PrincipalId.Generate();
        await AddUserAsync(principal, username).ConfigureAwait(false);
        Access.Register(principal);
        return Actor.Principal(principal);
    }

    /// <summary>A staff principal holding <paramref name="permissions"/> at <paramref name="scope"/>.</summary>
    public async Task<Actor> StaffAsync(string username, AccessScope scope, params string[] permissions)
    {
        var actor = await StaffAsync(username).ConfigureAwait(false);
        Access.Grant(actor.PrincipalIdOrNull!.Value, scope, permissions);
        return actor;
    }

    /// <summary>Sends one request in its own scope, as one inbound RPC would.</summary>
    public async Task<TResponse> SendAsync<TResponse>(IMessage request, Actor actor, Guid? session = null)
    {
        await using var scope = Services.CreateAsyncScope();
        var context = new OperationContext(RequestId.Generate(), CorrelationId.Generate(), null, actor);
        if (session is { } id)
        {
            context = context.WithSession(SessionId.From(id));
        }
        scope.ServiceProvider.GetRequiredService<RequestContext>().Set(context);
        var sender = scope.ServiceProvider.GetRequiredService<ISender>();
        return request switch
        {
            IAppCommand<TResponse> command => await sender.Send(command).ConfigureAwait(false),
            IAppQuery<TResponse> query => await sender.Send(query).ConfigureAwait(false),
            _ => throw new ArgumentException("not an application request", nameof(request)),
        };
    }

    public Task<TResponse> SendAsync<TResponse>(IMessage request) => SendAsync<TResponse>(request, Admin, AdminSession);

    /// <summary>The error a request fails with; fails the test when it succeeds.</summary>
    public async Task<ErrorCode> FailureAsync<TResponse>(IMessage request, Actor? actor = null, Guid? session = null)
    {
        var error = await Assert.ThrowsAsync<VietstarException>(
            () => actor is null ? SendAsync<TResponse>(request) : SendAsync<TResponse>(request, actor, session));
        return error.Code;
    }

    /// <summary>The refusal itself, for tests that read its message.</summary>
    public Task<VietstarException> ErrorAsync<TResponse>(IMessage request) => Assert.ThrowsAsync<VietstarException>(() => SendAsync<TResponse>(request));

    /// <summary><see cref="FailureAsync{TResponse}"/> for a request whose response type the caller does not name.</summary>
    public Task<ErrorCode> FailureOfAsync(IMessage request, Actor actor, Guid? session = null)
    {
        var response = request.GetType().GetInterfaces()
            .Single(i => i.IsGenericType && (i.GetGenericTypeDefinition() == typeof(IAppCommand<>) || i.GetGenericTypeDefinition() == typeof(IAppQuery<>)))
            .GetGenericArguments()[0];
        var method = typeof(OperationsHost).GetMethod(nameof(FailureAsync))!.MakeGenericMethod(response);
        return (Task<ErrorCode>)method.Invoke(this, [request, actor, session])!;
    }

    public async Task<T> ScalarAsync<T>(string sql, params object[] parameters)
    {
        await using var connection = new NpgsqlConnection(Database.ConnectionString);
        await connection.OpenAsync().ConfigureAwait(false);
        await using var command = new NpgsqlCommand(sql, connection);
        foreach (var parameter in parameters)
        {
            command.Parameters.AddWithValue(parameter);
        }
        return (T)(await command.ExecuteScalarAsync().ConfigureAwait(false))!;
    }

    public async Task<long> CountAsync(string sql, params object[] parameters) =>
        Convert.ToInt64(await ScalarAsync<object>(sql, parameters).ConfigureAwait(false), CultureInfo.InvariantCulture);

    public async Task ExecuteAsync(string sql, params object[] parameters)
    {
        await using var connection = new NpgsqlConnection(Database.ConnectionString);
        await connection.OpenAsync().ConfigureAwait(false);
        await using var command = new NpgsqlCommand(sql, connection);
        foreach (var parameter in parameters)
        {
            command.Parameters.AddWithValue(parameter);
        }
        await command.ExecuteNonQueryAsync().ConfigureAwait(false);
    }

    public async ValueTask DisposeAsync()
    {
        if (_started)
        {
            await App.StopAsync().ConfigureAwait(false);
        }
        await App.DisposeAsync().ConfigureAwait(false);
        await Database.DisposeAsync().ConfigureAwait(false);
    }

    private async Task AddUserAsync(PrincipalId principal, string username)
    {
        var suffix = Interlocked.Increment(ref _users);
        await ExecuteAsync(
            """
            INSERT INTO identity_users (id, username, email, display_name, status, version, created_at, updated_at)
            VALUES ($1, $2, $3, $2, 'active', 1, now(), now())
            """,
            principal.Value, username, $"ops{suffix}@example.vn").ConfigureAwait(false);
    }

    private static int FreePort()
    {
        using var listener = new TcpListener(IPAddress.Loopback, 0);
        listener.Start();
        return ((IPEndPoint)listener.LocalEndpoint).Port;
    }

    private static string Url(string connectionString)
    {
        var b = new NpgsqlConnectionStringBuilder(connectionString);
        return $"postgres://{Uri.EscapeDataString(b.Username!)}:{Uri.EscapeDataString(b.Password!)}@{b.Host}:{b.Port}/{b.Database}";
    }
}
