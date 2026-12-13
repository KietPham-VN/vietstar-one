using Microsoft.EntityFrameworkCore;
using Npgsql;
using Vietstar.TestSupport;

namespace Vietstar.Migrations.Tests;

public sealed class SchemaTests
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    [Fact]
    public void Model_and_migrations_agree()
    {
        using var context = new SchemaDbContext(SchemaDbContext.Options("Host=localhost;Database=unused"));
        Assert.False(context.Database.HasPendingModelChanges(), "the EF model has changes without a migration");
    }

    [Fact]
    public void Embedded_legacy_migrations_are_the_eleven_sqlx_files()
    {
        Assert.Equal(11, LegacyMigrations.All.Count);
        Assert.Equal(20261212030000, LegacyMigrations.All[0].Version);
        Assert.Equal("command idempotency and audit", LegacyMigrations.All[0].Description);
        Assert.Equal(20261216000100, LegacyMigrations.All[^1].Version);
        Assert.All(LegacyMigrations.All, m => Assert.Equal(48, m.Checksum.Length));
    }

    [Fact]
    public async Task Baseline_creates_the_legacy_schema_exactly()
    {
        await using var viaEf = await TestDatabase.CreateEmptyAsync(Ct);
        await using var viaSqlx = await TestDatabase.CreateEmptyAsync(Ct);
        var status = await SchemaMigrator.MigrateAsync(viaEf.ConnectionString, Ct);
        await ApplyLegacyAsync(viaSqlx.ConnectionString);

        Assert.Equal(SchemaState.Managed, status.State);
        Assert.Empty(status.Pending);
        var expected = await SchemaDump.ReadAsync(viaSqlx.ConnectionString, Ct);
        Assert.True(expected.Split('\n').Length > 200, "the schema dump is suspiciously small");
        Assert.Equal(expected, await SchemaDump.ReadAsync(viaEf.ConnectionString, Ct));
    }

    [Fact]
    public async Task Baseline_records_the_sqlx_history_the_rust_release_expects()
    {
        await using var database = await TestDatabase.CreateEmptyAsync(Ct);
        await SchemaMigrator.MigrateAsync(database.ConnectionString, Ct);

        await using var connection = new NpgsqlConnection(database.ConnectionString);
        await connection.OpenAsync(Ct);
        await using var command = new NpgsqlCommand("SELECT version, description, checksum, success FROM _sqlx_migrations ORDER BY version", connection);
        await using var reader = await command.ExecuteReaderAsync(Ct);
        foreach (var expected in LegacyMigrations.All)
        {
            Assert.True(await reader.ReadAsync(Ct));
            Assert.Equal(expected.Version, reader.GetInt64(0));
            Assert.Equal(expected.Description, reader.GetString(1));
            Assert.Equal(expected.Checksum, reader.GetFieldValue<byte[]>(2));
            Assert.True(reader.GetBoolean(3));
        }
        Assert.False(await reader.ReadAsync(Ct));
    }

    [Fact]
    public async Task Legacy_database_is_adopted_without_rerunning_the_baseline()
    {
        await using var database = await TestDatabase.CreateEmptyAsync(Ct);
        await ApplyLegacyAsync(database.ConnectionString);
        await ExecuteAsync(database.ConnectionString, LegacyHistoryWithChecksums());
        // A row that must survive adoption proves the baseline SQL did not run again.
        await ExecuteAsync(database.ConnectionString,
            "INSERT INTO identity_permissions (code, description, created_at) VALUES ('test.adoption.kept', 'kept', now())");

        Assert.Equal(SchemaState.Legacy, (await SchemaMigrator.StatusAsync(database.ConnectionString, Ct)).State);
        var status = await SchemaMigrator.MigrateAsync(database.ConnectionString, Ct);

        Assert.Equal(SchemaState.Managed, status.State);
        Assert.Empty(status.Pending);
        Assert.Equal(1L, await ScalarAsync<long>(database.ConnectionString, "SELECT count(*) FROM identity_permissions WHERE code = 'test.adoption.kept'"));
    }

    [Fact]
    public async Task Legacy_database_with_a_modified_migration_is_refused()
    {
        await using var database = await TestDatabase.CreateEmptyAsync(Ct);
        await ApplyLegacyAsync(database.ConnectionString);
        await ExecuteAsync(database.ConnectionString, LegacyHistoryWithChecksums());
        await ExecuteAsync(database.ConnectionString, "UPDATE _sqlx_migrations SET checksum = '\\x00'::bytea WHERE version = 20261214000000");

        var status = await SchemaMigrator.StatusAsync(database.ConnectionString, Ct);
        Assert.False(status.Compatible);
        Assert.Equal([20261214000000L], status.LegacyProblems);
        var error = await Assert.ThrowsAsync<InvalidOperationException>(() => SchemaMigrator.MigrateAsync(database.ConnectionString, Ct));
        Assert.Contains("20261214000000", error.Message, StringComparison.Ordinal);
    }

    [Fact]
    public async Task Database_with_unknown_tables_and_no_history_is_refused()
    {
        await using var database = await TestDatabase.CreateEmptyAsync(Ct);
        await ExecuteAsync(database.ConnectionString, "CREATE TABLE something_else (id int)");

        Assert.Equal(SchemaState.Foreign, (await SchemaMigrator.StatusAsync(database.ConnectionString, Ct)).State);
        await Assert.ThrowsAsync<InvalidOperationException>(() => SchemaMigrator.MigrateAsync(database.ConnectionString, Ct));
    }

    [Fact]
    public async Task Migrate_is_idempotent()
    {
        await using var database = await TestDatabase.CreateEmptyAsync(Ct);
        await SchemaMigrator.MigrateAsync(database.ConnectionString, Ct);
        var again = await SchemaMigrator.MigrateAsync(database.ConnectionString, Ct);
        Assert.Empty(again.Pending);
        Assert.True(again.Compatible);
    }

    private static async Task ApplyLegacyAsync(string connectionString)
    {
        foreach (var migration in LegacyMigrations.All)
        {
            await ExecuteAsync(connectionString, migration.Text);
        }
    }

    private static string LegacyHistoryWithChecksums() => Vietstar.Migrations.Migrations.LegacyBaselineSql.SqlxHistory();

    private static async Task ExecuteAsync(string connectionString, string sql)
    {
        await using var connection = new NpgsqlConnection(connectionString);
        await connection.OpenAsync(Ct);
        await using var command = new NpgsqlCommand(sql, connection);
        await command.ExecuteNonQueryAsync(Ct);
    }

    private static async Task<T> ScalarAsync<T>(string connectionString, string sql)
    {
        await using var connection = new NpgsqlConnection(connectionString);
        await connection.OpenAsync(Ct);
        await using var command = new NpgsqlCommand(sql, connection);
        return (T)(await command.ExecuteScalarAsync(Ct))!;
    }
}
