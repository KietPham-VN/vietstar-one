using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Vietstar.Migrations.Migrations;

/// <summary>
/// Which photographs have their WebP renditions in object storage. Those already stored have none until the server makes
/// them, and the previous release, whose inserts do not name the column, stores none either.
/// </summary>
[SchemaPhase(SchemaPhase.Expand, "Adds a column whose default is right for the rows the previous release writes.")]
public partial class CatalogWebpRenditions : Migration
{
    /// <inheritdoc />
    protected override void Up(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.AddColumn<bool>(
            name: "has_webp",
            table: "catalog_product_images",
            type: "boolean",
            nullable: false,
            defaultValue: false);
    }

    /// <inheritdoc />
    protected override void Down(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.DropColumn(
            name: "has_webp",
            table: "catalog_product_images");
    }
}
