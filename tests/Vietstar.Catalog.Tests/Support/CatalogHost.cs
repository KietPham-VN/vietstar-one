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
using Vietstar.Catalog.Domain;
using Vietstar.Catalog.Features.ChangeProductStatus;
using Vietstar.Catalog.Features.CreateProduct;
using Vietstar.Catalog.Media;
using Vietstar.Catalog.Views;
using Vietstar.Identity.Sessions;
using Vietstar.Server;
using Vietstar.SharedKernel;
using Vietstar.TestSupport;

namespace Vietstar.Catalog.Tests.Support;

/// <summary>
/// The server's own composition (<see cref="ServerApplication.Build"/>) over a fresh migrated database and a fresh
/// Garage bucket, with the identity module's ports replaced by <see cref="TestAccessControl"/> and
/// <see cref="TestSessions"/>. Module tests send messages through the container; transport tests also start the
/// listeners on free loopback ports.
/// </summary>
// S3453: the private constructor is reached through the static async factory below.
#pragma warning disable S3453
public sealed class CatalogHost : IAsyncDisposable
#pragma warning restore S3453
{
    private static readonly SemaphoreSlim BuildGate = new(1, 1);
    private int _users;

    private CatalogHost(TestDatabase database, WebApplication app, string bucket, Garage garage, PrincipalId admin)
    {
        Database = database;
        App = app;
        Bucket = bucket;
        Garage = garage;
        AdminId = admin;
    }

    public TestDatabase Database { get; }
    public WebApplication App { get; }
    public IServiceProvider Services => App.Services;
    public string Bucket { get; }
    public Garage Garage { get; }
    public PrincipalId AdminId { get; }
    public Actor Admin => Actor.Principal(AdminId);
    public TestAccessControl Access => Services.GetRequiredService<TestAccessControl>();
    public TestSessions Sessions => Services.GetRequiredService<TestSessions>();
    public IMediaStore Media => Services.GetRequiredService<IMediaStore>();
    public MediaSweep Sweep => Services.GetRequiredService<MediaSweep>();
    public Uri? GrpcAddress { get; private set; }
    public Uri? HttpAddress { get; private set; }

    /// <summary>Builds the host; with <paramref name="listen"/> it also serves gRPC and HTTP on loopback.</summary>
    public static async Task<CatalogHost> StartAsync(
        bool listen = false, Action<IServiceCollection>? services = null, string? publicUrl = null)
    {
        var cancellationToken = TestContext.Current.CancellationToken;
        var garage = await Garage.InstanceAsync().ConfigureAwait(false);
        var database = await TestDatabase.CreateAsync(cancellationToken).ConfigureAwait(false);
        var bucket = await garage.CreateBucketAsync().ConfigureAwait(false);
        var admin = PrincipalId.Generate();
        int grpcPort = 0, httpPort = 0;
        WebApplication app;
        await BuildGate.WaitAsync(cancellationToken).ConfigureAwait(false);
        try
        {
            // ServerApplication reads its settings from the process environment, as in production.
            Environment.SetEnvironmentVariable("DATABASE_URL", Url(database.ConnectionString));
            Environment.SetEnvironmentVariable("VIETSTAR_S3_ENDPOINT", garage.Endpoint.ToString());
            Environment.SetEnvironmentVariable("VIETSTAR_S3_REGION", Garage.Region);
            Environment.SetEnvironmentVariable("VIETSTAR_S3_BUCKET", bucket);
            Environment.SetEnvironmentVariable("VIETSTAR_S3_ACCESS_KEY_ID", garage.AccessKeyId);
            Environment.SetEnvironmentVariable("VIETSTAR_S3_SECRET_ACCESS_KEY", garage.SecretAccessKey);
            Environment.SetEnvironmentVariable("VIETSTAR_PUBLIC_URL", publicUrl);
            Environment.SetEnvironmentVariable("VIETSTAR_MEDIA_SWEEP", null);
            if (listen)
            {
                (grpcPort, httpPort) = (FreePort(), FreePort());
                Environment.SetEnvironmentVariable("VIETSTAR_GRPC_ADDR", $"127.0.0.1:{grpcPort}");
                Environment.SetEnvironmentVariable("VIETSTAR_HTTP_ADDR", $"127.0.0.1:{httpPort}");
            }
            else
            {
                Environment.SetEnvironmentVariable("VIETSTAR_GRPC_ADDR", null);
                Environment.SetEnvironmentVariable("VIETSTAR_HTTP_ADDR", null);
            }
            app = ServerApplication.Build([], builder =>
            {
                builder.Logging.ClearProviders();
                builder.Logging.SetMinimumLevel(LogLevel.Warning);
                var access = new TestAccessControl();
                access.Register(admin, TestAccessControl.AllCatalogPermissions);
                builder.Services.AddSingleton(access);
                builder.Services.AddSingleton<IAccessControl>(access);
                builder.Services.AddSingleton<TestSessions>();
                builder.Services.AddSingleton<ISessionAuthenticator>(sp => sp.GetRequiredService<TestSessions>());
                services?.Invoke(builder.Services);
            });
        }
        finally
        {
            BuildGate.Release();
        }
        var host = new CatalogHost(database, app, bucket, garage, admin);
        await host.AddUserAsync(admin, "root.admin").ConfigureAwait(false);
        if (listen)
        {
            await app.StartAsync(cancellationToken).ConfigureAwait(false);
            host.GrpcAddress = new Uri($"http://127.0.0.1:{grpcPort}");
            host.HttpAddress = new Uri($"http://127.0.0.1:{httpPort}");
        }
        return host;
    }

    /// <summary>Holds the process environment for a test that changes server settings.</summary>
    public static async Task<IDisposable> LockEnvironmentAsync()
    {
        await BuildGate.WaitAsync().ConfigureAwait(false);
        return new Release();
    }

    private sealed class Release : IDisposable
    {
        private int _released;

        public void Dispose()
        {
            if (Interlocked.Exchange(ref _released, 1) == 0)
            {
                BuildGate.Release();
            }
        }
    }

    /// <summary>Points the server's data source at a closed port: every database operation of the server fails.</summary>
    public static void WithoutDatabase(IServiceCollection services)
    {
        services.Replace(ServiceDescriptor.Singleton(_ => NpgsqlDataSource.Create("Host=127.0.0.1;Port=9;Username=nobody;Password=none;Timeout=2")));
        // The server refuses to start when the permission catalog cannot be synchronized (as the legacy server did);
        // these tests are about a database that fails after start-up.
        var sync = services.Single(d => d.ImplementationType == typeof(Vietstar.Server.Identity.PermissionCatalogSync));
        services.Remove(sync);
    }

    /// <summary>An active principal holding exactly <paramref name="permissions"/> (an identity user row exists).</summary>
    public async Task<Actor> StaffAsync(string username, params string[] permissions)
    {
        var principal = PrincipalId.Generate();
        await AddUserAsync(principal, username).ConfigureAwait(false);
        Access.Register(principal, permissions);
        return Actor.Principal(principal);
    }

    /// <summary>Sends one request in its own scope, as one inbound RPC would.</summary>
    public async Task<TResponse> SendAsync<TResponse>(IMessage request, Actor actor)
    {
        await using var scope = Services.CreateAsyncScope();
        SetContext(scope.ServiceProvider, actor);
        var sender = scope.ServiceProvider.GetRequiredService<ISender>();
        return request switch
        {
            IAppCommand<TResponse> command => await sender.Send(command).ConfigureAwait(false),
            IAppQuery<TResponse> query => await sender.Send(query).ConfigureAwait(false),
            _ => throw new ArgumentException("not an application request", nameof(request)),
        };
    }

    /// <summary>The upload flow as the gRPC service runs it: checks, processing, intent, storage, command.</summary>
    public async Task<UploadedImage> UploadAsync(Actor actor, Guid product, long expectedVersion, byte[] content, string alt = "", string? key = null)
    {
        await using var scope = Services.CreateAsyncScope();
        SetContext(scope.ServiceProvider, actor);
        return await scope.ServiceProvider.GetRequiredService<ProductImages>()
            .UploadAsync(product, expectedVersion, content, alt, key, CancellationToken.None).ConfigureAwait(false);
    }

    public async Task<ProductView> UploadAsync(ProductView product, string alt) =>
        (await UploadAsync(Admin, product.Id, product.Version, TestImages.Png(), alt).ConfigureAwait(false)).Product;

    public async Task<ProductView> DeleteImageAsync(Actor actor, Guid product, long expectedVersion, Guid image)
    {
        await using var scope = Services.CreateAsyncScope();
        SetContext(scope.ServiceProvider, actor);
        return await scope.ServiceProvider.GetRequiredService<ProductImages>()
            .DeleteAsync(product, expectedVersion, image, CancellationToken.None).ConfigureAwait(false);
    }

    public Task<ProductView> CreateAsync(string slug) => SendAsync<ProductView>(new CreateProduct(Fixtures.Input(slug)), Admin);


    public Task<ProductView> TransitionAsync(ProductView product, Transition transition) =>
        SendAsync<ProductView>(new ChangeProductStatus(product.Id, product.Version, transition), Admin);

    public async Task<long> CountAsync(string sql, Guid? id = null)
    {
        await using var connection = new NpgsqlConnection(Database.ConnectionString);
        await connection.OpenAsync().ConfigureAwait(false);
        await using var command = new NpgsqlCommand(sql, connection);
        if (id is { } value)
        {
            command.Parameters.AddWithValue(value);
        }
        return Convert.ToInt64(await command.ExecuteScalarAsync().ConfigureAwait(false), CultureInfo.InvariantCulture);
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

    /// <summary>Every catalog object in this host's bucket.</summary>
    public async Task<int> StoredAsync()
    {
        var count = 0;
        await foreach (var _ in Media.ListAsync(CancellationToken.None).ConfigureAwait(false))
        {
            count++;
        }
        return count;
    }

    public async ValueTask DisposeAsync()
    {
        await App.StopAsync().ConfigureAwait(false);
        await App.DisposeAsync().ConfigureAwait(false);
        await Database.DisposeAsync().ConfigureAwait(false);
    }

    private static void SetContext(IServiceProvider services, Actor actor) =>
        services.GetRequiredService<RequestContext>().Set(new OperationContext(RequestId.Generate(), CorrelationId.Generate(), null, actor));

    private async Task AddUserAsync(PrincipalId principal, string username)
    {
        var suffix = Interlocked.Increment(ref _users);
        await ExecuteAsync(
            """
            INSERT INTO identity_users (id, username, email, display_name, status, version, created_at, updated_at)
            VALUES ($1, $2, $3, $2, 'pending_activation', 1, now(), now())
            """,
            principal.Value, username, $"user{suffix}@example.vn").ConfigureAwait(false);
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

/// <summary>Shared inputs, as in the legacy harness.</summary>
public static class Fixtures
{
    public static ProductInput Input(string slug) => new()
    {
        Slug = slug,
        Name = "La Marzocco Linea PB",
        Brand = "La Marzocco",
        Model = "Linea PB 2GR",
        Category = "espresso_machine",
        Condition = "refurbished",
        Summary = "Máy pha hai group đã tân trang.",
        Description = "Kiểm tra áp suất và thay gioăng.",
        Specifications = [new Specification("Điện áp", "220 V")],
        PriceVnd = 145_000_000,
    };

    public static async Task<ErrorCode> CodeAsync(Func<Task> action)
    {
        ArgumentNullException.ThrowIfNull(action);
        var error = await Assert.ThrowsAsync<VietstarException>(action);
        return error.Code;
    }
}
