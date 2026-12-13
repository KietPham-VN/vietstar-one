using Mediator;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Logging.Abstractions;
using Npgsql;
using Vietstar.Application;
using Vietstar.Database;
using Vietstar.SharedKernel;
using Vietstar.TestSupport;

namespace Vietstar.Outbox.Tests;

/// <summary>
/// The legacy outbox test harness: a migrated database with the fixture tables, the command pipeline wired like
/// the server (events reach the outbox through it), and a data source for workers and operator commands.
/// </summary>
public sealed class OutboxHost : IAsyncDisposable
{
    private readonly ServiceProvider _provider;

    private OutboxHost(TestDatabase database, ServiceProvider provider, NpgsqlDataSource source)
    {
        Database = database;
        _provider = provider;
        Source = source;
    }

    public TestDatabase Database { get; }

    /// <summary>The pool workers and operator commands use (legacy <c>PgPool</c>).</summary>
    public NpgsqlDataSource Source { get; }

    /// <summary>The signed-in principal every fixture request runs as.</summary>
    public PrincipalId Principal { get; } = PrincipalId.Generate();

    /// <summary>The legacy test <c>config()</c>.</summary>
    public static OutboxWorkerOptions Config { get; } = new()
    {
        BatchSize = 2,
        MaxConcurrency = 2,
        PollInterval = TimeSpan.FromMilliseconds(25),
        LeaseDuration = TimeSpan.FromSeconds(30),
        MaxAttempts = 3,
        RetryBase = TimeSpan.FromSeconds(5),
        RetryCap = TimeSpan.FromSeconds(30),
    };

    /// <summary>A fresh database with the fixture tables (legacy <c>prepare</c>).</summary>
    public static async Task<OutboxHost> StartAsync(CancellationToken cancellationToken)
    {
        var database = await TestDatabase.CreateAsync(cancellationToken);
        var source = NpgsqlDataSource.Create(database.ConnectionString);
        await using (var command = source.CreateCommand("""
            CREATE TABLE fixture_aggregate (
                id uuid PRIMARY KEY, amount bigint NOT NULL, version bigint NOT NULL
            );
            CREATE TABLE fixture_projection (
                consumer text NOT NULL, id uuid NOT NULL, amount bigint NOT NULL,
                deliveries bigint NOT NULL, last_version bigint NOT NULL,
                PRIMARY KEY (consumer, id)
            );
            CREATE INDEX fixture_projection_list
                ON fixture_projection (consumer, amount, id);
            """))
        {
            await command.ExecuteNonQueryAsync(cancellationToken);
        }

        var services = new ServiceCollection();
        services.AddLogging(logging => logging.SetMinimumLevel(LogLevel.Warning));
        services.AddVietstarDatabase(new DatabaseOptions { Url = database.ConnectionString, MaxPoolSize = 20 });
        services.AddApplicationModule(typeof(OutboxHost).Assembly);
        services.AddMediator(options =>
        {
            options.ServiceLifetime = ServiceLifetime.Scoped;
            // Only the fixture's messages: the referenced modules' handlers are internal to their hosts.
            options.Assemblies = [typeof(OutboxHost)];
            // Must be a literal array: the Mediator source generator reads it from the syntax.
            options.PipelineBehaviors =
            [
                typeof(Vietstar.Database.Pipeline.ValidationBehavior<,>),
                typeof(Vietstar.Database.Pipeline.CommandTransactionBehavior<,>),
                typeof(Vietstar.Database.Pipeline.QueryBehavior<,>),
            ];
        });
        return new OutboxHost(database, services.BuildServiceProvider(new ServiceProviderOptions { ValidateScopes = true }), source);
    }

    /// <summary>A worker on this host's pool (legacy <c>Worker::new</c>).</summary>
    public OutboxWorker Worker(OutboxWorkerOptions options, params IOutboxConsumer[] consumers) =>
        new(Source, consumers, options, NullLogger<OutboxWorker>.Instance);

    public OutboxWorker Worker(params IOutboxConsumer[] consumers) => Worker(Config, consumers);

    /// <summary>A new fixture aggregate at version 0 (legacy <c>create</c>).</summary>
    public async Task<Guid> CreateAsync()
    {
        var id = Guid.CreateVersion7();
        await ExecuteAsync("INSERT INTO fixture_aggregate (id, amount, version) VALUES ($1, 0, 0)", id);
        return id;
    }

    /// <summary>Runs <see cref="Increment"/> through the command pipeline under an idempotency key (legacy <c>submit</c>).</summary>
    public Task<long> SubmitAsync(Guid id, long expected, long delta, string key) =>
        SendAsync<long>(new Increment(id, expected, delta, key));

    /// <summary>The consumer's projection, read through the query pipeline (legacy <c>projection</c>).</summary>
    public Task<ProjectionRow?> ProjectionAsync(string consumer, Guid id) =>
        SendAsync<ProjectionRow?>(new ReadProjection(consumer, id));

    /// <summary>Sends one request in its own scope, as one inbound RPC would.</summary>
    public async Task<TResponse> SendAsync<TResponse>(IMessage request)
    {
        await using var scope = _provider.CreateAsyncScope();
        scope.ServiceProvider.GetRequiredService<RequestContext>()
            .Set(new OperationContext(RequestId.Generate(), CorrelationId.Generate(), null, Actor.Principal(Principal)));
        var sender = scope.ServiceProvider.GetRequiredService<ISender>();
        return request switch
        {
            IAppCommand<TResponse> command => await sender.Send(command),
            IAppQuery<TResponse> query => await sender.Send(query),
            _ => throw new ArgumentException("not an application request", nameof(request)),
        };
    }

    public async Task<(string State, int Attempts)> OutboxStateAsync(Guid id, long version)
    {
        await using var command = Source.CreateCommand(
            "SELECT state, attempt_count FROM outbox_events WHERE aggregate_id = $1 AND aggregate_version = $2");
        command.Parameters.AddWithValue(id);
        command.Parameters.AddWithValue(version);
        await using var reader = await command.ExecuteReaderAsync();
        Assert.True(await reader.ReadAsync(), "no outbox event");
        return (reader.GetString(0), reader.GetInt32(1));
    }

    /// <summary>Appends an event type no worker subscribes to, as a module might for future consumers.</summary>
    public async Task<Guid> EnqueueUnsubscribedAsync(Guid id, long version)
    {
        var eventId = Guid.CreateVersion7();
        await ExecuteAsync("""
            INSERT INTO outbox_events (
                event_id, aggregate_id, aggregate_type, aggregate_version, event_type,
                schema_version, payload, correlation_id, created_at
            ) VALUES ($1, $2, 'fixture', $3, 'fixture.noted', 1, '{}', $4, clock_timestamp())
            """, eventId, id, version, Guid.CreateVersion7());
        return eventId;
    }

    public Task MakeDueAsync(Guid id) =>
        ExecuteAsync("UPDATE outbox_events SET next_attempt_at = clock_timestamp() WHERE aggregate_id = $1 AND state = 'pending'", id);

    public async Task ExpireLeaseAsync(Guid id)
    {
        var updated = await ExecuteAsync("""
            UPDATE outbox_events SET lease_expires_at = clock_timestamp() - interval '1 second'
            WHERE aggregate_id = $1 AND state = 'processing'
            """, id);
        Assert.Equal(1, updated);
    }

    /// <summary>Audit actions recorded without an actor (operator commands) for one resource.</summary>
    public async Task<List<string>> OperatorAuditsAsync(Guid resource)
    {
        await using var command = Source.CreateCommand("""
            SELECT action FROM audit_records WHERE resource_id = $1 AND actor_id IS NULL
            ORDER BY occurred_at, id
            """);
        command.Parameters.AddWithValue(resource);
        var actions = new List<string>();
        await using var reader = await command.ExecuteReaderAsync();
        while (await reader.ReadAsync())
        {
            actions.Add(reader.GetString(0));
        }
        return actions;
    }

    public Task<Guid> EventIdAsync(Guid id, long version) =>
        ScalarAsync<Guid>("SELECT event_id FROM outbox_events WHERE aggregate_id = $1 AND aggregate_version = $2", id, version);

    public async Task<T> ScalarAsync<T>(string sql, params object[] parameters)
    {
        await using var command = Source.CreateCommand(sql);
        foreach (var parameter in parameters)
        {
            command.Parameters.AddWithValue(parameter);
        }
        return (T)(await command.ExecuteScalarAsync())!;
    }

    public async Task<int> ExecuteAsync(string sql, params object[] parameters)
    {
        await using var command = Source.CreateCommand(sql);
        foreach (var parameter in parameters)
        {
            command.Parameters.AddWithValue(parameter);
        }
        return await command.ExecuteNonQueryAsync();
    }

    /// <summary>Polls until the event of <paramref name="id"/> at <paramref name="version"/> has been attempted <paramref name="attempts"/> times.</summary>
    public async Task WaitForAttemptsAsync(Guid id, long version, int attempts, TimeSpan timeout)
    {
        using var deadline = new CancellationTokenSource(timeout);
        while ((await OutboxStateAsync(id, version)).Attempts != attempts)
        {
            await Task.Delay(TimeSpan.FromMilliseconds(20), deadline.Token);
        }
    }

    public async ValueTask DisposeAsync()
    {
        await _provider.DisposeAsync();
        await Source.DisposeAsync();
        await Database.DisposeAsync();
    }
}
