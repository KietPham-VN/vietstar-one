using Mediator;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Npgsql;
using Vietstar.Application;
using Vietstar.Database;
using Vietstar.SharedKernel;
using Vietstar.TestSupport;

namespace Vietstar.Foundation.Tests;

/// <summary>A migrated database plus a test-only table, and a service provider wired like the server.</summary>
public sealed class PipelineHost : IAsyncDisposable
{
    private readonly ServiceProvider _provider;

    private PipelineHost(TestDatabase database, ServiceProvider provider, StatementLog statements)
    {
        Database = database;
        _provider = provider;
        Statements = statements;
    }

    public TestDatabase Database { get; }

    /// <summary>What the pipeline's data source sent to PostgreSQL.</summary>
    public StatementLog Statements { get; }

    public Probe Probe => _provider.GetRequiredService<Probe>();

    public IServiceProvider Services => _provider;

    public static async Task<PipelineHost> StartAsync(CancellationToken cancellationToken)
    {
        var database = await TestDatabase.CreateAsync(cancellationToken);
        await using (var connection = new NpgsqlConnection(database.ConnectionString))
        {
            await connection.OpenAsync(cancellationToken);
            await using var command = new NpgsqlCommand("""
                CREATE TABLE test_items (id uuid PRIMARY KEY, name text NOT NULL, version bigint NOT NULL);
                CREATE TABLE test_permissions (principal_id uuid NOT NULL, permission text NOT NULL, PRIMARY KEY (principal_id, permission));
                CREATE FUNCTION test_fail_serialization() RETURNS void LANGUAGE plpgsql
                    AS $$ BEGIN RAISE EXCEPTION 'conflict' USING ERRCODE = '40001'; END $$;
                """, connection);
            await command.ExecuteNonQueryAsync(cancellationToken);
        }

        var services = new ServiceCollection();
        services.AddLogging(logging => logging.SetMinimumLevel(LogLevel.Warning));
        var options = new DatabaseOptions { Url = ToUrl(database.ConnectionString), MaxPoolSize = 20 };
        // The same connection settings as the server's data source, reporting to the statement log.
        var statements = new StatementLog();
        // Registered by factory, so the provider owns and disposes the data source.
        services.AddSingleton(_ => statements.CreateDataSource(options.ConnectionString()));
        services.AddVietstarDatabase(options);
        services.AddModuleDbContext<TestDbContext>();
        services.AddApplicationModule(typeof(PipelineHost).Assembly);
        services.AddSingleton<Probe>();
        services.AddMediator(options =>
        {
            options.ServiceLifetime = ServiceLifetime.Scoped;
            // Must be a literal array: the Mediator source generator reads it from the syntax. Its order is
            // checked against DatabaseServiceCollectionExtensions.PipelineBehaviors by PipelineOrderTests.
            options.PipelineBehaviors =
            [
                typeof(Vietstar.Database.Pipeline.ValidationBehavior<,>),
                typeof(Vietstar.Database.Pipeline.CommandTransactionBehavior<,>),
                typeof(Vietstar.Database.Pipeline.QueryBehavior<,>),
            ];
        });
        return new PipelineHost(database, services.BuildServiceProvider(new ServiceProviderOptions { ValidateScopes = true }), statements);
    }

    /// <summary>Sends one request in its own scope, as one inbound RPC would.</summary>
    public async Task<TResponse> SendAsync<TResponse>(IMessage request, Actor actor, CancellationToken cancellationToken = default)
    {
        await using var scope = _provider.CreateAsyncScope();
        scope.ServiceProvider.GetRequiredService<RequestContext>()
            .Set(new OperationContext(RequestId.Generate(), CorrelationId.Generate(), null, actor));
        var sender = scope.ServiceProvider.GetRequiredService<ISender>();
        var result = request switch
        {
            IAppCommand<TResponse> command => await sender.Send(command, cancellationToken),
            IAppQuery<TResponse> query => await sender.Send(query, cancellationToken),
            _ => throw new ArgumentException("not an application request", nameof(request)),
        };
        return result;
    }

    public async Task GrantAsync(PrincipalId principal, string permission) =>
        await ExecuteAsync($"INSERT INTO test_permissions VALUES ('{principal.Value}', '{permission}') ON CONFLICT DO NOTHING");

    public async Task RevokeAsync(PrincipalId principal, string permission) =>
        await ExecuteAsync($"DELETE FROM test_permissions WHERE principal_id = '{principal.Value}' AND permission = '{permission}'");

    public async Task<long> CountAsync(string table, string where = "TRUE")
    {
        await using var connection = new NpgsqlConnection(Database.ConnectionString);
        await connection.OpenAsync();
        await using var command = new NpgsqlCommand($"SELECT count(*) FROM {table} WHERE {where}", connection);
        return (long)(await command.ExecuteScalarAsync())!;
    }

    public async Task ExecuteAsync(string sql)
    {
        await using var connection = new NpgsqlConnection(Database.ConnectionString);
        await connection.OpenAsync();
        await using var command = new NpgsqlCommand(sql, connection);
        await command.ExecuteNonQueryAsync();
    }

    public async ValueTask DisposeAsync()
    {
        await _provider.DisposeAsync();
        await Database.DisposeAsync();
    }

    private static string ToUrl(string connectionString)
    {
        var b = new NpgsqlConnectionStringBuilder(connectionString);
        return $"postgres://{Uri.EscapeDataString(b.Username!)}:{Uri.EscapeDataString(b.Password!)}@{b.Host}:{b.Port}/{b.Database}";
    }
}

/// <summary>Records what ran, in order, so tests can assert pipeline sequencing.</summary>
public sealed class Probe
{
    private readonly List<string> _steps = [];
    private int _handlerRuns;

    public IReadOnlyList<string> Steps { get { lock (_steps) { return [.. _steps]; } } }
    public int HandlerRuns => Volatile.Read(ref _handlerRuns);

    public void Step(string step) { lock (_steps) { _steps.Add(step); } }
    public void HandlerRan() => Interlocked.Increment(ref _handlerRuns);
}

public sealed class TestItem
{
    public Guid Id { get; set; }
    public string Name { get; set; } = string.Empty;
    public long Version { get; set; }
}

public sealed class TestDbContext(DbContextOptions<TestDbContext> options) : DbContext(options)
{
    public DbSet<TestItem> Items => Set<TestItem>();

    protected override void OnModelCreating(ModelBuilder modelBuilder)
    {
        modelBuilder.Entity<TestItem>(e =>
        {
            e.ToTable("test_items");
            e.Property(x => x.Id).HasColumnName("id").ValueGeneratedNever();
            e.Property(x => x.Name).HasColumnName("name");
            e.Property(x => x.Version).HasColumnName("version").IsConcurrencyToken();
        });
    }
}
