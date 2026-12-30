using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Vietstar.Migrations.Migrations;

/// <summary>
/// The website's opening hours as a weekly schedule beside the free text. The column is nullable and nothing is filled
/// in: a text that staff wrote stays as it is until they replace it. The check passes for NULL, which is what the
/// previous release's inserts leave behind, and its updates do not name the column.
/// </summary>
[SchemaPhase(SchemaPhase.Expand, "Adds a nullable column whose check accepts the rows the previous release writes.")]
public partial class CatalogBusinessSchedule : Migration
{
    /// <inheritdoc />
    protected override void Up(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.AddColumn<string>(
            name: "business_schedule",
            table: "catalog_site_settings",
            type: "jsonb",
            nullable: true);

        migrationBuilder.AddCheckConstraint(
            name: "catalog_site_settings_business_schedule_check",
            table: "catalog_site_settings",
            sql: "business_schedule IS NULL OR jsonb_array_length(business_schedule -> 'days') IS NOT DISTINCT FROM 7");
    }

    /// <inheritdoc />
    protected override void Down(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.DropCheckConstraint(
            name: "catalog_site_settings_business_schedule_check",
            table: "catalog_site_settings");

        migrationBuilder.DropColumn(
            name: "business_schedule",
            table: "catalog_site_settings");
    }
}
