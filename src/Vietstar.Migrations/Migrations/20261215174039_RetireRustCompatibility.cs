using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Vietstar.Migrations.Migrations;

/// <summary>
/// Retires the Rust release's compatibility layer (owner decision D1): its credential tables and columns, which only
/// the Rust sign-in, activation and reset flows used (Keycloak owns credentials), and the <c>_sqlx_migrations</c>
/// history that let the Rust release run on a .NET database. Dropping the columns also drops their CHECK constraints.
/// Irreversible: take and verify a backup first; rolling back means restoring it with the previous .NET release.
/// </summary>
[SchemaPhase(SchemaPhase.Contract, "Drops the Rust credential tables and columns.")]
public partial class RetireRustCompatibility : Migration
{
    /// <inheritdoc />
    protected override void Up(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.DropTable(
            name: "identity_auth_throttle");

        migrationBuilder.DropTable(
            name: "identity_password_tokens");

        migrationBuilder.DropColumn(
            name: "password_changed_at",
            table: "identity_users");

        migrationBuilder.DropColumn(
            name: "password_hash",
            table: "identity_users");

        // Written by the legacy baseline (and by SQLx on databases the Rust release created); never in the EF model.
        migrationBuilder.Sql("DROP TABLE IF EXISTS _sqlx_migrations");
    }

    /// <inheritdoc />
    protected override void Down(MigrationBuilder migrationBuilder) =>
        throw new System.NotSupportedException("The Rust compatibility layer cannot be restored; restore the pre-migration backup instead.");
}
