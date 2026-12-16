using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Vietstar.Migrations.Migrations;

/// <summary>
/// The schema of the retired Rust release: replays its 11 SQLx migrations verbatim on an empty database. It no longer
/// writes the <c>_sqlx_migrations</c> history that let the Rust release run on a .NET database (the closed rollback
/// path); databases that have it keep it until a later migration drops it. Not reversible.
/// </summary>
[SchemaPhase(SchemaPhase.Contract, "Creates the whole schema; no release runs before it.")]
public partial class LegacyBaseline : Migration
{
    protected override void Up(MigrationBuilder migrationBuilder)
    {
        foreach (var migration in LegacyMigrations.All)
        {
            migrationBuilder.Sql(migration.Text);
        }
    }

    protected override void Down(MigrationBuilder migrationBuilder) =>
        throw new System.NotSupportedException("The legacy baseline cannot be reverted; restore a backup instead.");
}
