using System.Security.Cryptography;
using Npgsql;
using Vietstar.TestSupport;

namespace Vietstar.WorkflowTrial.Checks.Support;

/// <summary>
/// The engine's own database on the disposable PostgreSQL server of the tests, owned by a role that has no other right:
/// it may not open another database of the server.
/// </summary>
public sealed class EngineDatabase : IAsyncDisposable
{
    private EngineDatabase(string name, string password)
    {
        Name = name;
        Password = password;
    }

    /// <summary>The name of the database and of its role.</summary>
    public string Name { get; }

    public string Password { get; }

    public static async Task<EngineDatabase> CreateAsync(string name, CancellationToken ct)
    {
        var database = new EngineDatabase(name, RandomNumberGenerator.GetHexString(32, lowercase: true));
        await ExecuteAsync($"CREATE ROLE \"{name}\" LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD '{database.Password}'", ct);
        await ExecuteAsync($"CREATE DATABASE \"{name}\" OWNER \"{name}\" TEMPLATE template0 ENCODING 'UTF8'", ct);
        await CloseOtherDatabasesAsync(ct);
        return database;
    }

    /// <summary>PostgreSQL lets every role open a new database. Call this again after creating one.</summary>
    public static async Task CloseOtherDatabasesAsync(CancellationToken ct)
    {
        foreach (var name in (await QueryAsync(ServerConnection(), "SELECT string_agg(datname, ',') FROM pg_database WHERE datallowconn", ct)).Split(','))
        {
            await ExecuteAsync($"REVOKE CONNECT ON DATABASE \"{name}\" FROM PUBLIC", ct);
        }
    }

    /// <summary>A connection as the engine's role, to its own database or to another one.</summary>
    public string ConnectionString(string? database = null) => new NpgsqlConnectionStringBuilder(ServerConnection())
    {
        Database = database ?? Name,
        Username = Name,
        Password = Password,
    }.ConnectionString;

    /// <summary>One value, as text, as the engine's role in its own database.</summary>
    public Task<string> ReadAsync(string sql, CancellationToken ct) => QueryAsync(ConnectionString(), sql, ct);

    /// <summary>One value, as text, as the administrator of the disposable server.</summary>
    public static Task<string> ReadServerAsync(string sql, CancellationToken ct) => QueryAsync(ServerConnection(), sql, ct);

    public async ValueTask DisposeAsync()
    {
        await ExecuteAsync($"DROP DATABASE IF EXISTS \"{Name}\" WITH (FORCE)", CancellationToken.None);
        await ExecuteAsync($"DROP ROLE IF EXISTS \"{Name}\"", CancellationToken.None);
    }

    private static string ServerConnection() => TestDatabase.ServerConnectionString();

    private static async Task<string> QueryAsync(string connectionString, string sql, CancellationToken ct)
    {
        await using var connection = new NpgsqlConnection(connectionString);
        await connection.OpenAsync(ct);
        await using var command = new NpgsqlCommand(sql, connection);
        return Convert.ToString(await command.ExecuteScalarAsync(ct), System.Globalization.CultureInfo.InvariantCulture) ?? "";
    }

    private static async Task ExecuteAsync(string sql, CancellationToken ct)
    {
        await using var connection = new NpgsqlConnection(ServerConnection());
        await connection.OpenAsync(ct);
        await using var command = new NpgsqlCommand(sql, connection);
        await command.ExecuteNonQueryAsync(ct);
    }
}
