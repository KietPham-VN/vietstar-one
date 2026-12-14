using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Vietstar.Migrations.Migrations;

/// <summary>
/// The schema of the Rust release: replays its 11 SQLx migrations verbatim on an empty database and records
/// them in <c>_sqlx_migrations</c>. Existing databases are adopted instead (see <see cref="SchemaMigrator"/>):
/// this migration is then marked applied without running. Not reversible.
/// </summary>
public partial class LegacyBaseline : Migration
{
    protected override void Up(MigrationBuilder migrationBuilder)
    {
        foreach (var migration in LegacyMigrations.All)
        {
            migrationBuilder.Sql(migration.Text);
        }
        migrationBuilder.Sql(LegacyBaselineSql.SqlxHistory());
    }

    protected override void Down(MigrationBuilder migrationBuilder) =>
        throw new System.NotSupportedException("The legacy baseline cannot be reverted; restore a backup instead.");
}
