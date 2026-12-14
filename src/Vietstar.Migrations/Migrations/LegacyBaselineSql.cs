using System.Globalization;
using System.Text;

namespace Vietstar.Migrations.Migrations;

internal static class LegacyBaselineSql
{
    /// <summary>
    /// The <c>_sqlx_migrations</c> table exactly as SQLx creates it, plus a row per legacy migration, so a
    /// database created here is recognized as fully migrated by the Rust release (rollback path).
    /// </summary>
    public static string SqlxHistory()
    {
        var sql = new StringBuilder("""
            CREATE TABLE IF NOT EXISTS _sqlx_migrations (
                version BIGINT PRIMARY KEY,
                description TEXT NOT NULL,
                installed_on TIMESTAMPTZ NOT NULL DEFAULT now(),
                success BOOLEAN NOT NULL,
                checksum BYTEA NOT NULL,
                execution_time BIGINT NOT NULL
            );

            """);
        foreach (var migration in LegacyMigrations.All)
        {
            sql.Append(CultureInfo.InvariantCulture,
                $"INSERT INTO _sqlx_migrations (version, description, success, checksum, execution_time) VALUES ({migration.Version}, '{migration.Description.Replace("'", "''", StringComparison.Ordinal)}', TRUE, '\\x{Convert.ToHexStringLower(migration.Checksum)}'::bytea, 0);\n");
        }
        return sql.ToString();
    }
}
