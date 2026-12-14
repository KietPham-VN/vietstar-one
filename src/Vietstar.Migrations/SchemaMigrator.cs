using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using Npgsql;

namespace Vietstar.Migrations;

/// <summary>Where a database stands relative to this release's migrations.</summary>
public sealed record SchemaStatus(
    SchemaState State,
    IReadOnlyList<string> Applied,
    IReadOnlyList<string> Pending,
    IReadOnlyList<string> Unknown,
    IReadOnlyList<long> LegacyProblems)
{
    /// <summary>True when this release can run against the database (pending migrations are allowed).</summary>
    public bool Compatible => State != SchemaState.Foreign && Unknown.Count == 0 && LegacyProblems.Count == 0;

    public string Describe() =>
        $"schema: {State}; applied {Applied.Count}, pending [{string.Join(", ", Pending)}], " +
        $"unknown to this release [{string.Join(", ", Unknown)}], legacy migrations not matching [{string.Join(", ", LegacyProblems)}]";
}

public enum SchemaState
{
    /// <summary>No application tables: the baseline creates the schema.</summary>
    Empty,
    /// <summary>Migrated by the Rust release only: adopted by recording the baseline as applied.</summary>
    Legacy,
    /// <summary>EF migration history present.</summary>
    Managed,
    /// <summary>Tables present but neither history: refused.</summary>
    Foreign,
}

/// <summary>
/// The only way the schema changes: forward-only EF migrations, run by <c>vietstar-admin migrate</c> (never at
/// application start-up). A database migrated by the Rust release is adopted only when all 11 SQLx migrations
/// are recorded as successful with the checksums of the embedded files.
/// </summary>
public static class SchemaMigrator
{
    // Session-level advisory lock so two operators cannot adopt or migrate concurrently.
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
            if (before.State == SchemaState.Legacy)
            {
                await AdoptAsync(context, cancellationToken).ConfigureAwait(false);
            }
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
        var legacyExists = await ScalarAsync<bool>(connection, "SELECT to_regclass('public._sqlx_migrations') IS NOT NULL", cancellationToken).ConfigureAwait(false);
        var legacyProblems = legacyExists ? await LegacyProblemsAsync(connection, cancellationToken).ConfigureAwait(false) : [];

        if (historyExists)
        {
            var applied = (await context.Database.GetAppliedMigrationsAsync(cancellationToken).ConfigureAwait(false)).ToList();
            return new SchemaStatus(SchemaState.Managed, applied, known.Except(applied).ToList(), applied.Except(known).ToList(), legacyProblems);
        }
        if (legacyExists)
        {
            return new SchemaStatus(SchemaState.Legacy, [], known, [], legacyProblems);
        }
        var tables = await ScalarAsync<long>(connection,
            "SELECT count(*) FROM pg_catalog.pg_tables WHERE schemaname = 'public'", cancellationToken).ConfigureAwait(false);
        return new SchemaStatus(tables == 0 ? SchemaState.Empty : SchemaState.Foreign, [], known, [], []);
    }

    /// <summary>Versions that are missing, failed, modified or unknown compared to the embedded legacy files.</summary>
    private static async Task<List<long>> LegacyProblemsAsync(NpgsqlConnection connection, CancellationToken cancellationToken)
    {
        var recorded = new Dictionary<long, (byte[] Checksum, bool Success)>();
        await using (var command = new NpgsqlCommand("SELECT version, checksum, success FROM _sqlx_migrations", connection))
        await using (var reader = await command.ExecuteReaderAsync(cancellationToken).ConfigureAwait(false))
        {
            while (await reader.ReadAsync(cancellationToken).ConfigureAwait(false))
            {
                recorded[reader.GetInt64(0)] = (reader.GetFieldValue<byte[]>(1), reader.GetBoolean(2));
            }
        }
        var problems = new List<long>();
        foreach (var migration in LegacyMigrations.All)
        {
            if (!recorded.Remove(migration.Version, out var row) || !row.Success || !row.Checksum.AsSpan().SequenceEqual(migration.Checksum))
            {
                problems.Add(migration.Version);
            }
        }
        problems.AddRange(recorded.Keys);
        problems.Sort();
        return problems;
    }

    private static async Task AdoptAsync(SchemaDbContext context, CancellationToken cancellationToken)
    {
        var history = context.GetService<IHistoryRepository>();
        var baseline = context.Database.GetMigrations().First();
        var script = history.GetCreateIfNotExistsScript()
            + history.GetInsertScript(new HistoryRow(baseline, ProductInfo.GetVersion()));
        await context.Database.ExecuteSqlRawAsync(script, cancellationToken).ConfigureAwait(false);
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
