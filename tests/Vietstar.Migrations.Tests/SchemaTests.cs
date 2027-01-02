using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using Npgsql;
using Vietstar.TestSupport;

namespace Vietstar.Migrations.Tests;

public sealed class SchemaTests
{
    private const string BaselineMigration = "20261213173853_LegacyBaseline";
    private const string ExternalIdentityMigration = "20261213180643_ExternalIdentity";
    private const string RetireMigration = "20261215174039_RetireRustCompatibility";

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    [Fact]
    public async Task Migrated_schema_has_the_provider_tables_and_no_rust_credentials()
    {
        await using var database = await TestDatabase.CreateEmptyAsync(Ct);
        var status = await SchemaMigrator.MigrateAsync(database.ConnectionString, Ct);

        Assert.Equal(SchemaState.Managed, status.State);
        Assert.Empty(status.Pending);
        foreach (var table in new[] { "identity_external_identities", "identity_oidc_sessions", "identity_logout_tokens", "identity_data_protection_keys", "identity_sessions", "identity_users" })
        {
            Assert.True(await ExistsAsync(database.ConnectionString, table), table);
        }
        await AssertRustCompatibilityGoneAsync(database.ConnectionString);
        // The provider's revocation reasons are accepted.
        var reasons = await ScalarAsync<string>(database.ConnectionString,
            "SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conname = 'identity_sessions_revoked_reason_check'");
        Assert.Contains("'idp_logout'", reasons, StringComparison.Ordinal);
        Assert.Contains("'idp_session_ended'", reasons, StringComparison.Ordinal);
    }

    /// <summary>
    /// A database the .NET stack migrated before the retirement (DEMO, DEV): EF history up to <c>ExternalIdentity</c>,
    /// the SQLx history the old baseline wrote, and rows in the legacy tables. It migrates forward without adoption,
    /// keeps its accounts and loses only the legacy credentials.
    /// </summary>
    [Fact]
    public async Task Database_migrated_before_the_retirement_migrates_forward()
    {
        await using var database = await TestDatabase.CreateEmptyAsync(Ct);
        await using (var context = new SchemaDbContext(SchemaDbContext.Options(database.ConnectionString)))
        {
            await context.GetService<IMigrator>().MigrateAsync(ExternalIdentityMigration, cancellationToken: Ct);
        }
        await ExecuteAsync(database.ConnectionString, """
            CREATE TABLE _sqlx_migrations (
                version BIGINT PRIMARY KEY, description TEXT NOT NULL, installed_on TIMESTAMPTZ NOT NULL DEFAULT now(),
                success BOOLEAN NOT NULL, checksum BYTEA NOT NULL, execution_time BIGINT NOT NULL);
            INSERT INTO _sqlx_migrations (version, description, success, checksum, execution_time)
            VALUES (20261212030000, 'command idempotency and audit', TRUE, '\x00'::bytea, 0);
            INSERT INTO identity_users (id, username, email, display_name, status, password_hash, password_changed_at, version, created_at, updated_at)
            VALUES ('01900000-0000-7000-8000-000000000001', 'kept.user', 'kept@example.test', 'Kept', 'active',
                    '$argon2id$v=19$m=19456,t=2,p=1$c2FsdHNhbHQ$aGFzaGhhc2hoYXNoaGFzaA', now(), 1, now(), now());
            INSERT INTO identity_password_tokens (id, user_id, purpose, token_hash, created_at, expires_at)
            VALUES ('01900000-0000-7000-8000-000000000002', '01900000-0000-7000-8000-000000000001', 'reset',
                    decode(repeat('ab', 32), 'hex'), now(), now() + INTERVAL '1 hour');
            INSERT INTO identity_auth_throttle (bucket, key_hash, window_started_at, attempts, updated_at)
            VALUES ('login_account', decode(repeat('cd', 32), 'hex'), now(), 1, now());
            """);
        var before = await SchemaMigrator.StatusAsync(database.ConnectionString, Ct);
        Assert.Equal((SchemaState.Managed, true), (before.State, before.Compatible));
        Assert.Equal([RetireMigration, "20261218142955_OperationsSlice", "20261219041404_OperationsBranchAccess", "20261219075940_OperationsMenuAndTables", "20261219083724_OperationsIngredientsAndRecipes", "20261220055635_CatalogLeads", "20261222015934_OperationsActiveOrderIndexes", "20261224150000_OperationsStockHistoryOrder", "20261229151258_CatalogBusinessSchedule", "20261231124540_CatalogWebpRenditions", "20270102034037_OperationsCoffeeBatches"], before.Pending);

        var after = await SchemaMigrator.MigrateAsync(database.ConnectionString, Ct);

        Assert.Equal(SchemaState.Managed, after.State);
        Assert.Empty(after.Pending);
        await AssertRustCompatibilityGoneAsync(database.ConnectionString);
        Assert.Equal("active", await ScalarAsync<string>(database.ConnectionString, "SELECT status FROM identity_users WHERE username = 'kept.user'"));
    }

    /// <summary>
    /// Migrations are applied forward only (a release is rolled back from its backup), but each one written since the
    /// retirement keeps a working <c>Down</c>: reverting them all to the retirement and applying them again ends at the
    /// same schema, so a reverted development database is never left half-built.
    /// </summary>
    [Fact]
    public async Task Migrations_since_the_retirement_revert_and_apply_again()
    {
        await using var database = await TestDatabase.CreateEmptyAsync(Ct);
        await SchemaMigrator.MigrateAsync(database.ConnectionString, Ct);
        const string Tables = "SELECT count(*) FROM information_schema.tables WHERE table_schema = 'public' AND table_name LIKE 'operations\\_%'";
        var operationsTables = await ScalarAsync<long>(database.ConnectionString, Tables);
        Assert.True(operationsTables > 10, $"only {operationsTables} operations tables");

        await using (var context = new SchemaDbContext(SchemaDbContext.Options(database.ConnectionString)))
        {
            await context.GetService<IMigrator>().MigrateAsync(RetireMigration, cancellationToken: Ct);
            var applied = await context.Database.GetAppliedMigrationsAsync(Ct);
            Assert.Equal(RetireMigration, applied.Last());
        }
        Assert.Equal(0, await ScalarAsync<long>(database.ConnectionString, Tables));

        var status = await SchemaMigrator.MigrateAsync(database.ConnectionString, Ct);
        Assert.Empty(status.Pending);
        Assert.Equal(operationsTables, await ScalarAsync<long>(database.ConnectionString, Tables));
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

        Assert.False(await ExistsAsync(database.ConnectionString, "_sqlx_migrations"));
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

    private static async Task AssertRustCompatibilityGoneAsync(string connectionString)
    {
        foreach (var table in new[] { "identity_password_tokens", "identity_auth_throttle", "_sqlx_migrations" })
        {
            Assert.False(await ExistsAsync(connectionString, table), table);
        }
        Assert.Equal(0L, await ScalarAsync<long>(connectionString,
            "SELECT count(*) FROM information_schema.columns WHERE table_name = 'identity_users' AND column_name IN ('password_hash', 'password_changed_at')"));
        Assert.Equal(0L, await ScalarAsync<long>(connectionString,
            "SELECT count(*) FROM pg_constraint WHERE conrelid = 'identity_users'::regclass AND pg_get_constraintdef(oid) LIKE '%password%'"));
    }

    private static Task<bool> ExistsAsync(string connectionString, string table) =>
        ScalarAsync<bool>(connectionString, $"SELECT to_regclass('public.{table}') IS NOT NULL");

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
