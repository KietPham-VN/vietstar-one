using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using Npgsql;
using Vietstar.TestSupport;

namespace Vietstar.Migrations.Tests;

public sealed class SchemaTests
{
    private const string BaselineMigration = "20261213173853_LegacyBaseline";

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    [Fact]
    public async Task External_identity_migration_is_additive_for_the_legacy_release()
    {
        await using var database = await TestDatabase.CreateEmptyAsync(Ct);
        var status = await SchemaMigrator.MigrateAsync(database.ConnectionString, Ct);

        Assert.Equal(SchemaState.Managed, status.State);
        Assert.Empty(status.Pending);
        foreach (var table in new[] { "identity_external_identities", "identity_oidc_sessions", "identity_logout_tokens", "identity_data_protection_keys" })
        {
            Assert.True(await ScalarAsync<bool>(database.ConnectionString, $"SELECT to_regclass('public.{table}') IS NOT NULL"), table);
        }
        // Everything the Rust release reads and writes is still there.
        foreach (var table in new[] { "identity_password_tokens", "identity_auth_throttle", "identity_sessions", "identity_users" })
        {
            Assert.True(await ScalarAsync<bool>(database.ConnectionString, $"SELECT to_regclass('public.{table}') IS NOT NULL"), table);
        }
        Assert.Equal(1L, await ScalarAsync<long>(database.ConnectionString,
            "SELECT count(*) FROM information_schema.columns WHERE table_name = 'identity_users' AND column_name = 'password_hash'"));
        // Active accounts no longer need a local password; the legacy revocation reasons stay valid and the new ones are accepted.
        Assert.Equal(0L, await ScalarAsync<long>(database.ConnectionString, "SELECT count(*) FROM pg_constraint WHERE conname = 'identity_users_check'"));
        var reasons = await ScalarAsync<string>(database.ConnectionString,
            "SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conname = 'identity_sessions_revoked_reason_check'");
        Assert.Contains("'logout_all'", reasons, StringComparison.Ordinal);
        Assert.Contains("'idp_logout'", reasons, StringComparison.Ordinal);
        Assert.Contains("'idp_session_ended'", reasons, StringComparison.Ordinal);
    }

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
    }

    [Fact]
    public async Task Baseline_creates_the_legacy_schema_exactly()
    {
        await using var viaEf = await TestDatabase.CreateEmptyAsync(Ct);
        await using var viaSqlx = await TestDatabase.CreateEmptyAsync(Ct);
        // Only the baseline: later migrations deliberately extend the legacy schema.
        await using (var context = new SchemaDbContext(SchemaDbContext.Options(viaEf.ConnectionString)))
        {
            await context.GetService<IMigrator>().MigrateAsync(BaselineMigration, cancellationToken: Ct);
        }
        await ApplyLegacyAsync(viaSqlx.ConnectionString);

        var expected = await SchemaDump.ReadAsync(viaSqlx.ConnectionString, Ct);
        Assert.True(expected.Split('\n').Length > 200, "the schema dump is suspiciously small");
        Assert.Equal(expected, await SchemaDump.ReadAsync(viaEf.ConnectionString, Ct));
    }

    [Fact]
    public async Task Baseline_no_longer_writes_the_sqlx_history()
    {
        await using var database = await TestDatabase.CreateEmptyAsync(Ct);
        await SchemaMigrator.MigrateAsync(database.ConnectionString, Ct);

        Assert.False(await ScalarAsync<bool>(database.ConnectionString, "SELECT to_regclass('public._sqlx_migrations') IS NOT NULL"));
    }

    [Fact]
    public async Task Database_migrated_only_by_the_rust_release_is_refused()
    {
        await using var database = await TestDatabase.CreateEmptyAsync(Ct);
        await ApplyLegacyAsync(database.ConnectionString);
        await ExecuteAsync(database.ConnectionString, """
            CREATE TABLE _sqlx_migrations (
                version BIGINT PRIMARY KEY, description TEXT NOT NULL, installed_on TIMESTAMPTZ NOT NULL DEFAULT now(),
                success BOOLEAN NOT NULL, checksum BYTEA NOT NULL, execution_time BIGINT NOT NULL);
            INSERT INTO _sqlx_migrations (version, description, success, checksum, execution_time)
            VALUES (20261212030000, 'command idempotency and audit', TRUE, '\x00'::bytea, 0);
            """);

        var status = await SchemaMigrator.StatusAsync(database.ConnectionString, Ct);
        Assert.Equal(SchemaState.Foreign, status.State);
        Assert.False(status.Compatible);
        await Assert.ThrowsAsync<InvalidOperationException>(() => SchemaMigrator.MigrateAsync(database.ConnectionString, Ct));
        Assert.False(await ScalarAsync<bool>(database.ConnectionString, $"SELECT to_regclass('public.\"{SchemaDbContext.HistoryTable}\"') IS NOT NULL"));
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
