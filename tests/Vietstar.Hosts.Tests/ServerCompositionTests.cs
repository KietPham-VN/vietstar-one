using System.Globalization;
using Mediator;
using Microsoft.AspNetCore.Builder;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Npgsql;
using Vietstar.Database;
using Vietstar.Server;

namespace Vietstar.Hosts.Tests;

[CollectionDefinition("environment", DisableParallelization = true)]
public sealed class EnvironmentGroup;

/// <summary>The server's composition root registers the pipeline exactly as the canonical order says.</summary>
[Collection("environment")]
public sealed class ServerCompositionTests
{
    [Fact]
    public void Server_registers_the_canonical_pipeline_behaviors_in_order()
    {
        IServiceCollection? services = null;
        WithEnvironment(Composition(), () =>
        {
            using var app = ServerApplication.Build([], builder => services = builder.Services);
        });
        // Mediator registers behaviors closed per message, in PipelineBehaviors order, honouring constraints.
        var registered = services!
            .Where(d => d.ServiceType.IsGenericType && d.ServiceType.GetGenericTypeDefinition() == typeof(IPipelineBehavior<,>))
            .GroupBy(d => d.ServiceType.GetGenericArguments()[0])
            .ToDictionary(g => g.Key, g => g.Select(d => Definition(d.ImplementationType!)).ToArray());
        var canonical = DatabaseServiceCollectionExtensions.PipelineBehaviors;
        var messages = ApplicationMessages().ToArray();
        // Not vacuous: every integrated module contributes its commands and queries.
        Assert.Contains(messages, m => m.Namespace?.StartsWith("Vietstar.Catalog.", StringComparison.Ordinal) == true && IsCommand(m));
        Assert.Contains(messages, m => m.Namespace?.StartsWith("Vietstar.Catalog.", StringComparison.Ordinal) == true && !IsCommand(m));
        Assert.Contains(messages, m => m.Namespace?.StartsWith("Vietstar.Identity.", StringComparison.Ordinal) == true && IsCommand(m));
        Assert.Contains(messages, m => m.Namespace?.StartsWith("Vietstar.Identity.", StringComparison.Ordinal) == true && !IsCommand(m));
        foreach (var message in messages)
        {
            var expected = IsCommand(message) ? canonical.Where(t => t.Name != "QueryBehavior`2") : canonical.Where(t => t.Name != "CommandTransactionBehavior`2");
            Assert.True(registered.TryGetValue(message, out var actual), $"{message.FullName} has no pipeline");
            Assert.Equal(expected, actual);
        }
        Assert.All(services!.Where(d => d.ServiceType.IsGenericType && d.ServiceType.GetGenericTypeDefinition() == typeof(IPipelineBehavior<,>)),
            d => Assert.Equal(ServiceLifetime.Scoped, d.Lifetime));
    }

    [Fact]
    public async Task Models_are_built_before_the_first_request_without_a_database()
    {
        IServiceCollection? services = null;
        WebApplication? app = null;
        WithEnvironment(Composition(), () => app = ServerApplication.Build([], builder => services = builder.Services));
        await using var built = app!;
        Assert.Contains(services!, d => d.ServiceType == typeof(IHostedService) && d.ImplementationType == typeof(ModelWarmUp));
        var factories = built.Services.GetServices<IModuleDbContextFactory>().ToArray();
        Assert.True(factories.Length >= 4, "a module's context is not registered");

        // Port 1 answers nobody: a warm-up that reached for the database would fail.
        await new ModelWarmUp(factories).StartAsync(TestContext.Current.CancellationToken);
    }

    [Fact]
    public void Server_keeps_connections_open_within_the_pool_size()
    {
        foreach (var (size, kept) in new[] { ("16", 4), ("2", 2) })
        {
            WithEnvironment(new(Composition()) { ["VIETSTAR_DATABASE_POOL_SIZE"] = size }, () =>
            {
                using var app = ServerApplication.Build([]);
                var pool = new NpgsqlConnectionStringBuilder(app.Services.GetRequiredService<NpgsqlDataSource>().ConnectionString);
                Assert.Equal((kept, int.Parse(size, CultureInfo.InvariantCulture)), (pool.MinPoolSize, pool.MaxPoolSize));
            });
        }
    }

    // Composition only: the database and the object storage are synthetic, and nothing is contacted.
    private static Dictionary<string, string?> Composition() => new()
    {
        ["DATABASE_URL"] = "postgres://nobody@127.0.0.1:1/none",
        ["VIETSTAR_GRPC_ADDR"] = "127.0.0.1:59001",
        ["VIETSTAR_HTTP_ADDR"] = "127.0.0.1:59002",
        ["VIETSTAR_S3_ENDPOINT"] = "http://127.0.0.1:1",
        ["VIETSTAR_S3_BUCKET"] = "unused",
        ["VIETSTAR_S3_ACCESS_KEY_ID"] = "unused",
        ["VIETSTAR_S3_SECRET_ACCESS_KEY"] = "unused",
    };

    private static Type Definition(Type type) => type.IsGenericType ? type.GetGenericTypeDefinition() : type;

    private static bool IsCommand(Type message) =>
        message.GetInterfaces().Any(i => i.IsGenericType && i.GetGenericTypeDefinition() == typeof(Vietstar.Application.IAppCommand<>));

    /// <summary>Every application command and query in the Vietstar assemblies the server loads.</summary>
    private static IEnumerable<Type> ApplicationMessages() => AppDomain.CurrentDomain.GetAssemblies()
        .Where(a => a.GetName().Name?.StartsWith("Vietstar.", StringComparison.Ordinal) == true && !a.GetName().Name!.EndsWith(".Tests", StringComparison.Ordinal))
        .SelectMany(a => a.GetTypes())
        .Where(t => !t.IsAbstract && !t.IsInterface && t.GetInterfaces().Any(i => i.IsGenericType
            && (i.GetGenericTypeDefinition() == typeof(Vietstar.Application.IAppCommand<>) || i.GetGenericTypeDefinition() == typeof(Vietstar.Application.IAppQuery<>))));

    [Fact]
    public void Server_without_a_database_registers_no_pipeline()
    {
        IServiceCollection? services = null;
        WithEnvironment(new() { ["VIETSTAR_GRPC_ADDR"] = "127.0.0.1:59001", ["VIETSTAR_HTTP_ADDR"] = "127.0.0.1:59002" }, () =>
        {
            using var app = ServerApplication.Build([], builder => services = builder.Services);
        });
        Assert.DoesNotContain(services!, d => d.ServiceType.IsGenericType && d.ServiceType.GetGenericTypeDefinition() == typeof(IPipelineBehavior<,>));
    }

    internal static void WithEnvironment(Dictionary<string, string?> values, Action action)
    {
        string[] cleared = ["DATABASE_URL", "DATABASE_URL_FILE", "VIETSTAR_ENVIRONMENT", "VIETSTAR_GRPC_REFLECTION"];
        var previous = values.Keys.Concat(cleared).Distinct().ToDictionary(k => k, Environment.GetEnvironmentVariable);
        try
        {
            foreach (var name in cleared)
            {
                Environment.SetEnvironmentVariable(name, null);
            }
            foreach (var (name, value) in values)
            {
                Environment.SetEnvironmentVariable(name, value);
            }
            action();
        }
        finally
        {
            foreach (var (name, value) in previous)
            {
                Environment.SetEnvironmentVariable(name, value);
            }
        }
    }
}
