using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Vietstar.Migrations.Migrations;

/// <summary>
/// Increment 06.3, ingredients and recipes: pack units and the pack unit and factor a receipt was entered with; the
/// semi-finished kind; recipes of modifiers and of branches with their own versions and withdrawal; service modes on
/// recipe lines; one consumption movement per line, ingredient and recipe. Columns are nullable or defaulted, the
/// recipe variant becomes optional, and the replaced keys and checks are wider than before.
/// </summary>
[SchemaPhase(SchemaPhase.Expand,
    "Adds nullable or defaulted columns and a table; relaxes the variant column; replaces the version, consumption and receipt "
    + "rules by wider ones that accept every row the previous release writes (a company variant recipe, a receipt in a standard unit, "
    + "one consumption per line and ingredient).")]
public partial class OperationsIngredientsAndRecipes : Migration
{
    /// <inheritdoc />
    protected override void Up(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.DropIndex(
            name: "operations_stock_movements_consumption_key",
            table: "operations_stock_movements");

        migrationBuilder.DropCheckConstraint(
            name: "operations_stock_movements_receipt_check",
            table: "operations_stock_movements");

        migrationBuilder.DropIndex(
            name: "operations_recipes_variant_version_key",
            table: "operations_recipes");

        migrationBuilder.DropIndex(
            name: "operations_recipe_lines_ingredient_key",
            table: "operations_recipe_lines");

        migrationBuilder.DropCheckConstraint(
            name: "operations_ingredients_kind_check",
            table: "operations_ingredients");

        migrationBuilder.RenameIndex(
            name: "IX_operations_recipe_lines_ingredient_id",
            table: "operations_recipe_lines",
            newName: "operations_recipe_lines_ingredient_id_idx");

        migrationBuilder.AddColumn<decimal>(
            name: "pack_factor",
            table: "operations_stock_movements",
            type: "numeric(18,3)",
            precision: 18,
            scale: 3,
            nullable: true);

        migrationBuilder.AddColumn<Guid>(
            name: "pack_unit_id",
            table: "operations_stock_movements",
            type: "uuid",
            nullable: true);

        migrationBuilder.AlterColumn<Guid>(
            name: "variant_id",
            table: "operations_recipes",
            type: "uuid",
            nullable: true,
            oldClrType: typeof(Guid),
            oldType: "uuid");

        migrationBuilder.AddColumn<Guid>(
            name: "branch_id",
            table: "operations_recipes",
            type: "uuid",
            nullable: true);

        migrationBuilder.AddColumn<Guid>(
            name: "modifier_id",
            table: "operations_recipes",
            type: "uuid",
            nullable: true);

        migrationBuilder.AddColumn<DateTimeOffset>(
            name: "withdrawn_at",
            table: "operations_recipes",
            type: "timestamp with time zone",
            nullable: true);

        migrationBuilder.AddColumn<Guid>(
            name: "withdrawn_by",
            table: "operations_recipes",
            type: "uuid",
            nullable: true);

        migrationBuilder.AddColumn<short>(
            name: "service_modes",
            table: "operations_recipe_lines",
            type: "smallint",
            nullable: false,
            defaultValue: (short)7);

        migrationBuilder.CreateTable(
            name: "operations_ingredient_pack_units",
            columns: table => new
            {
                id = table.Column<Guid>(type: "uuid", nullable: false),
                ingredient_id = table.Column<Guid>(type: "uuid", nullable: false),
                name = table.Column<string>(type: "text", nullable: false),
                factor = table.Column<decimal>(type: "numeric(18,3)", precision: 18, scale: 3, nullable: false),
                status = table.Column<string>(type: "text", nullable: false),
                created_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false),
                updated_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false)
            },
            constraints: table =>
            {
                table.PrimaryKey("PK_operations_ingredient_pack_units", x => x.id);
                table.CheckConstraint("operations_ingredient_pack_units_factor_check", "factor > 0 AND factor <= 1000000");
                table.CheckConstraint("operations_ingredient_pack_units_name_check", "char_length(name) BETWEEN 1 AND 40");
                table.CheckConstraint("operations_ingredient_pack_units_status_check", "status IN ('active', 'inactive')");
                table.ForeignKey(
                    name: "operations_ingredient_pack_units_ingredient_id_fkey",
                    column: x => x.ingredient_id,
                    principalTable: "operations_ingredients",
                    principalColumn: "id",
                    onDelete: ReferentialAction.Restrict);
            });

        migrationBuilder.CreateIndex(
            name: "IX_operations_stock_movements_pack_unit_id",
            table: "operations_stock_movements",
            column: "pack_unit_id");

        migrationBuilder.CreateIndex(
            name: "operations_stock_movements_consumption_recipe_key",
            table: "operations_stock_movements",
            columns: new[] { "source_line_id", "ingredient_id", "recipe_id" },
            unique: true,
            filter: "(movement_type = 'sale_consumption'::text)");

        migrationBuilder.AddCheckConstraint(
            name: "operations_stock_movements_pack_check",
            table: "operations_stock_movements",
            sql: "(pack_unit_id IS NULL AND pack_factor IS NULL) OR (pack_unit_id IS NOT NULL AND pack_factor > 0)");

        migrationBuilder.AddCheckConstraint(
            name: "operations_stock_movements_receipt_entry_check",
            table: "operations_stock_movements",
            sql: "movement_type <> 'receipt' OR (quantity > 0 AND entered_quantity > 0 AND unit_cost >= 0 AND (entered_unit IS NULL) <> (pack_unit_id IS NULL))");

        migrationBuilder.CreateIndex(
            name: "operations_recipes_branch_id_idx",
            table: "operations_recipes",
            column: "branch_id");

        migrationBuilder.CreateIndex(
            name: "operations_recipes_modifier_id_idx",
            table: "operations_recipes",
            column: "modifier_id");

        migrationBuilder.CreateIndex(
            name: "operations_recipes_subject_version_key",
            table: "operations_recipes",
            columns: new[] { "variant_id", "modifier_id", "branch_id", "version" },
            unique: true)
            .Annotation("Npgsql:NullsDistinct", false);

        migrationBuilder.AddCheckConstraint(
            name: "operations_recipes_subject_check",
            table: "operations_recipes",
            sql: "(variant_id IS NULL) <> (modifier_id IS NULL)");

        migrationBuilder.AddCheckConstraint(
            name: "operations_recipes_withdrawn_check",
            table: "operations_recipes",
            sql: "(withdrawn_at IS NULL AND withdrawn_by IS NULL) OR (withdrawn_at IS NOT NULL AND withdrawn_by IS NOT NULL AND branch_id IS NOT NULL)");

        migrationBuilder.AddCheckConstraint(
            name: "operations_recipe_lines_service_modes_check",
            table: "operations_recipe_lines",
            sql: "service_modes BETWEEN 1 AND 7");

        migrationBuilder.AddCheckConstraint(
            name: "operations_ingredients_kind_check",
            table: "operations_ingredients",
            sql: "kind IN ('raw', 'semi_finished')");

        migrationBuilder.CreateIndex(
            name: "operations_ingredient_pack_units_name_key",
            table: "operations_ingredient_pack_units",
            columns: new[] { "ingredient_id", "name" },
            unique: true);

        migrationBuilder.AddForeignKey(
            name: "operations_recipes_branch_id_fkey",
            table: "operations_recipes",
            column: "branch_id",
            principalTable: "operations_branches",
            principalColumn: "id",
            onDelete: ReferentialAction.Restrict);

        migrationBuilder.AddForeignKey(
            name: "operations_recipes_modifier_id_fkey",
            table: "operations_recipes",
            column: "modifier_id",
            principalTable: "operations_modifiers",
            principalColumn: "id",
            onDelete: ReferentialAction.Restrict);

        migrationBuilder.AddForeignKey(
            name: "operations_stock_movements_pack_unit_id_fkey",
            table: "operations_stock_movements",
            column: "pack_unit_id",
            principalTable: "operations_ingredient_pack_units",
            principalColumn: "id",
            onDelete: ReferentialAction.Restrict);
    }

    /// <inheritdoc />
    protected override void Down(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.DropForeignKey(
            name: "operations_recipes_branch_id_fkey",
            table: "operations_recipes");

        migrationBuilder.DropForeignKey(
            name: "operations_recipes_modifier_id_fkey",
            table: "operations_recipes");

        migrationBuilder.DropForeignKey(
            name: "operations_stock_movements_pack_unit_id_fkey",
            table: "operations_stock_movements");

        migrationBuilder.DropTable(
            name: "operations_ingredient_pack_units");

        migrationBuilder.DropIndex(
            name: "IX_operations_stock_movements_pack_unit_id",
            table: "operations_stock_movements");

        migrationBuilder.DropIndex(
            name: "operations_stock_movements_consumption_recipe_key",
            table: "operations_stock_movements");

        migrationBuilder.DropCheckConstraint(
            name: "operations_stock_movements_pack_check",
            table: "operations_stock_movements");

        migrationBuilder.DropCheckConstraint(
            name: "operations_stock_movements_receipt_entry_check",
            table: "operations_stock_movements");

        migrationBuilder.DropIndex(
            name: "operations_recipes_branch_id_idx",
            table: "operations_recipes");

        migrationBuilder.DropIndex(
            name: "operations_recipes_modifier_id_idx",
            table: "operations_recipes");

        migrationBuilder.DropIndex(
            name: "operations_recipes_subject_version_key",
            table: "operations_recipes");

        migrationBuilder.DropCheckConstraint(
            name: "operations_recipes_subject_check",
            table: "operations_recipes");

        migrationBuilder.DropCheckConstraint(
            name: "operations_recipes_withdrawn_check",
            table: "operations_recipes");

        migrationBuilder.DropCheckConstraint(
            name: "operations_recipe_lines_service_modes_check",
            table: "operations_recipe_lines");

        migrationBuilder.DropCheckConstraint(
            name: "operations_ingredients_kind_check",
            table: "operations_ingredients");

        migrationBuilder.DropColumn(
            name: "pack_factor",
            table: "operations_stock_movements");

        migrationBuilder.DropColumn(
            name: "pack_unit_id",
            table: "operations_stock_movements");

        migrationBuilder.DropColumn(
            name: "branch_id",
            table: "operations_recipes");

        migrationBuilder.DropColumn(
            name: "modifier_id",
            table: "operations_recipes");

        migrationBuilder.DropColumn(
            name: "withdrawn_at",
            table: "operations_recipes");

        migrationBuilder.DropColumn(
            name: "withdrawn_by",
            table: "operations_recipes");

        migrationBuilder.DropColumn(
            name: "service_modes",
            table: "operations_recipe_lines");

        migrationBuilder.RenameIndex(
            name: "operations_recipe_lines_ingredient_id_idx",
            table: "operations_recipe_lines",
            newName: "IX_operations_recipe_lines_ingredient_id");

        migrationBuilder.AlterColumn<Guid>(
            name: "variant_id",
            table: "operations_recipes",
            type: "uuid",
            nullable: false,
            defaultValue: Guid.Empty,
            oldClrType: typeof(Guid),
            oldType: "uuid",
            oldNullable: true);

        migrationBuilder.CreateIndex(
            name: "operations_stock_movements_consumption_key",
            table: "operations_stock_movements",
            columns: new[] { "source_line_id", "ingredient_id" },
            unique: true,
            filter: "(movement_type = 'sale_consumption'::text)");

        migrationBuilder.AddCheckConstraint(
            name: "operations_stock_movements_receipt_check",
            table: "operations_stock_movements",
            sql: "movement_type <> 'receipt' OR (quantity > 0 AND entered_quantity > 0 AND entered_unit IS NOT NULL AND unit_cost >= 0)");

        migrationBuilder.CreateIndex(
            name: "operations_recipes_variant_version_key",
            table: "operations_recipes",
            columns: new[] { "variant_id", "version" },
            unique: true);

        migrationBuilder.CreateIndex(
            name: "operations_recipe_lines_ingredient_key",
            table: "operations_recipe_lines",
            columns: new[] { "recipe_id", "ingredient_id" },
            unique: true);

        migrationBuilder.AddCheckConstraint(
            name: "operations_ingredients_kind_check",
            table: "operations_ingredients",
            sql: "kind IN ('raw')");
    }
}
