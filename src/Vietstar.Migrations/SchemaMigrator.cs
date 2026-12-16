using Microsoft.EntityFrameworkCore;
using Npgsql;

namespace Vietstar.Migrations;

/// <summary>Where a database stands relative to this release's migrations.</summary>
public sealed record SchemaStatus(
    SchemaState State,
    IReadOnlyList<string> Applied,
    IReadOnlyList<string> Pending,
    IReadOnlyList<string> Unknown)
{
    /// <summary>True when this release can run against the database (pending migrations are allowed).</summary>
    public bool Compatible => State != SchemaState.Foreign && Unknown.Count == 0;

    public string Describe() =>
        $"schema: {State}; applied {Applied.Count}, pending [{string.Join(", ", Pending)}], " +
        $"unknown to this release [{string.Join(", ", Unknown)}]";
}

public enum SchemaState
{
    /// <summary>No application tables: the baseline creates the schema.</summary>
    Empty,
    /// <summary>EF migration history present.</summary>
    Managed,
    /// <summary>Tables present but no EF migration history (for example a database only the Rust release migrated): refused.</summary>
    Foreign,
}

/// <summary>
/// The only way the schema changes: forward-only EF migrations, run by <c>vietstar-admin migrate</c> (never at
/// application start-up). Every database it accepts already has the EF history; one migrated only by the retired Rust
/// release (SQLx history, no EF history) is refused as foreign: restore a .NET-era backup instead.
/// </summary>
public static class SchemaMigrator
{
    // Session-level advisory lock so two operators cannot migrate concurrently.
    private const long LockKey = 0x5654_5354_4d49_4752; // "VTSTMIGR"

    public static async Task<SchemaStatus> StatusAsync(string connectionString, CancellationToken cancellationToken = default)
    {
        await using var connection = new NpgsqlConnection(connectionString);
        await connection.OpenAsync(cancellationToken).ConfigureAwait(false);
        return await StatusAsync(connection, cancellationToken).ConfigureAwait(false);
    }

    public static async Task<SchemaStatus> MigrateAsync(string connectionString, CancellationToken cancellationToken = default)
    {
        await using var connection = new NpgsqlConnection(connectionString);
        await connection.OpenAsync(cancellationToken).ConfigureAwait(false);
        await ExecuteAsync(connection, $"SELECT pg_advisory_lock({LockKey})", cancellationToken).ConfigureAwait(false);
        try
        {
            var before = await StatusAsync(connection, cancellationToken).ConfigureAwait(false);
            if (!before.Compatible)
            {
                throw new InvalidOperationException(before.Describe());
            }
            await using var context = new SchemaDbContext(Options(connection));
            await context.Database.MigrateAsync(cancellationToken).ConfigureAwait(false);
            return await StatusAsync(connection, cancellationToken).ConfigureAwait(false);
        }
        finally
        {
            await ExecuteAsync(connection, $"SELECT pg_advisory_unlock({LockKey})", CancellationToken.None).ConfigureAwait(false);
        }
    }

    private static async Task<SchemaStatus> StatusAsync(NpgsqlConnection connection, CancellationToken cancellationToken)
    {
        await using var context = new SchemaDbContext(Options(connection));
        var known = context.Database.GetMigrations().ToList();
        var historyExists = await ScalarAsync<bool>(connection, $"SELECT to_regclass('public.\"{SchemaDbContext.HistoryTable}\"') IS NOT NULL", cancellationToken).ConfigureAwait(false);
        if (historyExists)
        {
            var applied = (await context.Database.GetAppliedMigrationsAsync(cancellationToken).ConfigureAwait(false)).ToList();
            return new SchemaStatus(SchemaState.Managed, applied, known.Except(applied).ToList(), applied.Except(known).ToList());
        }
        var tables = await ScalarAsync<long>(connection,
            "SELECT count(*) FROM pg_catalog.pg_tables WHERE schemaname = 'public'", cancellationToken).ConfigureAwait(false);
        return new SchemaStatus(tables == 0 ? SchemaState.Empty : SchemaState.Foreign, [], known, []);
    }

    private static DbContextOptions<SchemaDbContext> Options(NpgsqlConnection connection) =>
        new DbContextOptionsBuilder<SchemaDbContext>()
            .UseNpgsql(connection, npgsql => npgsql
                .MigrationsAssembly(typeof(SchemaDbContext).Assembly.GetName().Name)
                .MigrationsHistoryTable(SchemaDbContext.HistoryTable)
                .CommandTimeout(600))
            .Options;

    private static async Task ExecuteAsync(NpgsqlConnection connection, string sql, CancellationToken cancellationToken)
    {
        await using var command = new NpgsqlCommand(sql, connection);
        await command.ExecuteNonQueryAsync(cancellationToken).ConfigureAwait(false);
    }

    private static async Task<T> ScalarAsync<T>(NpgsqlConnection connection, string sql, CancellationToken cancellationToken)
    {
        await using var command = new NpgsqlCommand(sql, connection);
        return (T)(await command.ExecuteScalarAsync(cancellationToken).ConfigureAwait(false))!;
    }
}
