using System.Globalization;
using Npgsql;
using Vietstar.Migrations;

namespace Vietstar.TestSupport;

/// <summary>
/// Disposable databases on the PostgreSQL server named by <c>VIETSTAR_TEST_DATABASE_URL</c> (a role allowed to
/// create databases; synthetic credentials only, never a DEV/DEMO server). Each database is cloned from a
/// template migrated once per test run, and dropped afterwards. Tests fail rather than skip without it.
/// </summary>
public sealed class TestDatabase : IAsyncDisposable
{
    public const string Variable = "VIETSTAR_TEST_DATABASE_URL";
    private const string TemplatePrefix = "vt_template_";
    private static readonly SemaphoreSlim TemplateGate = new(1, 1);
    private static string? _template;

    private TestDatabase(string name, string connectionString)
    {
        Name = name;
        ConnectionString = connectionString;
    }

    public string Name { get; }

    /// <summary>Connection string of this test's own database.</summary>
    public string ConnectionString { get; }

    /// <summary>The server URL from the environment, as a Npgsql connection string to the maintenance database.</summary>
    public static string ServerConnectionString()
    {
        var url = Environment.GetEnvironmentVariable(Variable);
        if (string.IsNullOrWhiteSpace(url))
        {
            throw new InvalidOperationException(
                $"{Variable} is not set. Integration tests need a disposable PostgreSQL server, e.g. postgres://vietstar_test:<password>@127.0.0.1:25432/postgres");
        }
        var builder = Vietstar.Database.PostgresUrl.ToBuilder(url);
        builder.Pooling = false;
        return builder.ConnectionString;
    }

    /// <summary>A new, fully migrated database.</summary>
    public static async Task<TestDatabase> CreateAsync(CancellationToken cancellationToken = default)
    {
        var template = await TemplateAsync(cancellationToken).ConfigureAwait(false);
        return await CreateFromAsync(template, cancellationToken).ConfigureAwait(false);
    }

    /// <summary>A new, empty database (no migrations), for schema tests.</summary>
    public static Task<TestDatabase> CreateEmptyAsync(CancellationToken cancellationToken = default) =>
        CreateFromAsync("template0", cancellationToken);

    private static async Task<TestDatabase> CreateFromAsync(string template, CancellationToken cancellationToken)
    {
        var name = "vt_" + Guid.CreateVersion7().ToString("N", CultureInfo.InvariantCulture);
        await using (var connection = new NpgsqlConnection(ServerConnectionString()))
        {
            await connection.OpenAsync(cancellationToken).ConfigureAwait(false);
            await using var command = new NpgsqlCommand($"CREATE DATABASE \"{name}\" TEMPLATE \"{template}\" ENCODING 'UTF8'", connection);
            await command.ExecuteNonQueryAsync(cancellationToken).ConfigureAwait(false);
        }
        var builder = new NpgsqlConnectionStringBuilder(ServerConnectionString()) { Database = name, Pooling = true };
        return new TestDatabase(name, builder.ConnectionString);
    }

    private static async Task<string> TemplateAsync(CancellationToken cancellationToken)
    {
        if (_template is not null)
        {
            return _template;
        }
        await TemplateGate.WaitAsync(cancellationToken).ConfigureAwait(false);
        try
        {
            if (_template is null)
            {
                var empty = await CreateEmptyAsync(cancellationToken).ConfigureAwait(false);
                await SchemaMigrator.MigrateAsync(empty.ConnectionString, cancellationToken).ConfigureAwait(false);
                NpgsqlConnection.ClearAllPools();
                var name = TemplatePrefix + empty.Name[3..];
                await using var connection = new NpgsqlConnection(ServerConnectionString());
                await connection.OpenAsync(cancellationToken).ConfigureAwait(false);
                await using var command = new NpgsqlCommand($"ALTER DATABASE \"{empty.Name}\" RENAME TO \"{name}\"", connection);
                await command.ExecuteNonQueryAsync(cancellationToken).ConfigureAwait(false);
                _template = name;
                AppDomain.CurrentDomain.ProcessExit += (_, _) => DropAsync(name).GetAwaiter().GetResult();
            }
            return _template;
        }
        finally
        {
            TemplateGate.Release();
        }
    }

    public async ValueTask DisposeAsync()
    {
        NpgsqlConnection.ClearAllPools();
        await DropAsync(Name).ConfigureAwait(false);
    }

    private static async Task DropAsync(string name)
    {
        await using var connection = new NpgsqlConnection(ServerConnectionString());
        await connection.OpenAsync().ConfigureAwait(false);
        await using var command = new NpgsqlCommand($"DROP DATABASE IF EXISTS \"{name}\" WITH (FORCE)", connection);
        await command.ExecuteNonQueryAsync().ConfigureAwait(false);
    }
}
