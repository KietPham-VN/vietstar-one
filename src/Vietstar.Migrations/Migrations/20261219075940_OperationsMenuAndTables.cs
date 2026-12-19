using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Vietstar.Migrations.Migrations;

/// <summary>
/// Increment 06.3, menu and tables: modifier groups and their attachment to items, the modifiers stored on order lines,
/// a branch's prices and sold-out marks, and branch tables. New tables and one defaulted column only, so the previous
/// release's reads and writes are unchanged.
/// </summary>
public partial class OperationsMenuAndTables : Migration
{
    /// <inheritdoc />
    protected override void Up(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.AddColumn<bool>(
            name: "sold_out",
            table: "operations_branch_menu_items",
            type: "boolean",
            nullable: false,
            defaultValueSql: "false");

        migrationBuilder.CreateTable(
            name: "operations_branch_variant_prices",
            columns: table => new
            {
                branch_id = table.Column<Guid>(type: "uuid", nullable: false),
                variant_id = table.Column<Guid>(type: "uuid", nullable: false),
                price = table.Column<long>(type: "bigint", nullable: false),
                updated_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false),
                updated_by = table.Column<Guid>(type: "uuid", nullable: false)
            },
            constraints: table =>
            {
                table.PrimaryKey("PK_operations_branch_variant_prices", x => new { x.branch_id, x.variant_id });
                table.CheckConstraint("operations_branch_variant_prices_price_check", "price BETWEEN 0 AND 100000000");
                table.ForeignKey(
                    name: "operations_branch_variant_prices_branch_id_fkey",
                    column: x => x.branch_id,
                    principalTable: "operations_branches",
                    principalColumn: "id",
                    onDelete: ReferentialAction.Restrict);
                table.ForeignKey(
                    name: "operations_branch_variant_prices_variant_id_fkey",
                    column: x => x.variant_id,
                    principalTable: "operations_menu_variants",
                    principalColumn: "id",
                    onDelete: ReferentialAction.Restrict);
            });

        migrationBuilder.CreateTable(
            name: "operations_modifier_groups",
            columns: table => new
            {
                id = table.Column<Guid>(type: "uuid", nullable: false),
                name = table.Column<string>(type: "text", nullable: false),
                min_selected = table.Column<int>(type: "integer", nullable: false),
                max_selected = table.Column<int>(type: "integer", nullable: false),
                status = table.Column<string>(type: "text", nullable: false),
                version = table.Column<long>(type: "bigint", nullable: false),
                created_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false),
                updated_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false)
            },
            constraints: table =>
            {
                table.PrimaryKey("PK_operations_modifier_groups", x => x.id);
                table.CheckConstraint("operations_modifier_groups_name_check", "char_length(name) BETWEEN 1 AND 60");
                table.CheckConstraint("operations_modifier_groups_selection_check", "min_selected >= 0 AND max_selected BETWEEN 1 AND 10 AND min_selected <= max_selected");
                table.CheckConstraint("operations_modifier_groups_status_check", "status IN ('active', 'inactive')");
            });

        migrationBuilder.CreateTable(
            name: "operations_tables",
            columns: table => new
            {
                id = table.Column<Guid>(type: "uuid", nullable: false),
                branch_id = table.Column<Guid>(type: "uuid", nullable: false),
                code = table.Column<string>(type: "text", nullable: false, collation: "C"),
                status = table.Column<string>(type: "text", nullable: false),
                version = table.Column<long>(type: "bigint", nullable: false),
                created_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false),
                updated_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false)
            },
            constraints: table =>
            {
                table.PrimaryKey("PK_operations_tables", x => x.id);
                table.CheckConstraint("operations_tables_code_check", "char_length(code) BETWEEN 1 AND 10");
                table.CheckConstraint("operations_tables_status_check", "status IN ('active', 'inactive')");
                table.ForeignKey(
                    name: "operations_tables_branch_id_fkey",
                    column: x => x.branch_id,
                    principalTable: "operations_branches",
                    principalColumn: "id",
                    onDelete: ReferentialAction.Restrict);
            });

        migrationBuilder.CreateTable(
            name: "operations_menu_item_modifier_groups",
            columns: table => new
            {
                item_id = table.Column<Guid>(type: "uuid", nullable: false),
                group_id = table.Column<Guid>(type: "uuid", nullable: false),
                position = table.Column<int>(type: "integer", nullable: false)
            },
            constraints: table =>
            {
                table.PrimaryKey("PK_operations_menu_item_modifier_groups", x => new { x.item_id, x.group_id });
                table.ForeignKey(
                    name: "operations_menu_item_modifier_groups_group_id_fkey",
                    column: x => x.group_id,
                    principalTable: "operations_modifier_groups",
                    principalColumn: "id",
                    onDelete: ReferentialAction.Restrict);
                table.ForeignKey(
                    name: "operations_menu_item_modifier_groups_item_id_fkey",
                    column: x => x.item_id,
                    principalTable: "operations_menu_items",
                    principalColumn: "id",
                    onDelete: ReferentialAction.Restrict);
            });

        migrationBuilder.CreateTable(
            name: "operations_modifiers",
            columns: table => new
            {
                id = table.Column<Guid>(type: "uuid", nullable: false),
                group_id = table.Column<Guid>(type: "uuid", nullable: false),
                name = table.Column<string>(type: "text", nullable: false),
                price = table.Column<long>(type: "bigint", nullable: false),
                position = table.Column<int>(type: "integer", nullable: false),
                status = table.Column<string>(type: "text", nullable: false)
            },
            constraints: table =>
            {
                table.PrimaryKey("PK_operations_modifiers", x => x.id);
                table.CheckConstraint("operations_modifiers_name_check", "char_length(name) BETWEEN 1 AND 60");
                table.CheckConstraint("operations_modifiers_price_check", "price BETWEEN 0 AND 100000000");
                table.CheckConstraint("operations_modifiers_status_check", "status IN ('active', 'inactive')");
                table.ForeignKey(
                    name: "operations_modifiers_group_id_fkey",
                    column: x => x.group_id,
                    principalTable: "operations_modifier_groups",
                    principalColumn: "id",
                    onDelete: ReferentialAction.Restrict);
            });

        migrationBuilder.CreateTable(
            name: "operations_branch_sold_out_modifiers",
            columns: table => new
            {
                branch_id = table.Column<Guid>(type: "uuid", nullable: false),
                modifier_id = table.Column<Guid>(type: "uuid", nullable: false),
                marked_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false),
                marked_by = table.Column<Guid>(type: "uuid", nullable: false)
            },
            constraints: table =>
            {
                table.PrimaryKey("PK_operations_branch_sold_out_modifiers", x => new { x.branch_id, x.modifier_id });
                table.ForeignKey(
                    name: "operations_branch_sold_out_modifiers_branch_id_fkey",
                    column: x => x.branch_id,
                    principalTable: "operations_branches",
                    principalColumn: "id",
                    onDelete: ReferentialAction.Restrict);
                table.ForeignKey(
                    name: "operations_branch_sold_out_modifiers_modifier_id_fkey",
                    column: x => x.modifier_id,
                    principalTable: "operations_modifiers",
                    principalColumn: "id",
                    onDelete: ReferentialAction.Restrict);
            });

        migrationBuilder.CreateTable(
            name: "operations_order_line_modifiers",
            columns: table => new
            {
                order_line_id = table.Column<Guid>(type: "uuid", nullable: false),
                position = table.Column<int>(type: "integer", nullable: false),
                modifier_id = table.Column<Guid>(type: "uuid", nullable: false),
                name = table.Column<string>(type: "text", nullable: false),
                price = table.Column<long>(type: "bigint", nullable: false)
            },
            constraints: table =>
            {
                table.PrimaryKey("PK_operations_order_line_modifiers", x => new { x.order_line_id, x.position });
                table.CheckConstraint("operations_order_line_modifiers_name_check", "char_length(name) BETWEEN 1 AND 60");
                table.CheckConstraint("operations_order_line_modifiers_position_check", "position >= 1");
                table.CheckConstraint("operations_order_line_modifiers_price_check", "price BETWEEN 0 AND 100000000");
                table.ForeignKey(
                    name: "operations_order_line_modifiers_modifier_id_fkey",
                    column: x => x.modifier_id,
                    principalTable: "operations_modifiers",
                    principalColumn: "id",
                    onDelete: ReferentialAction.Restrict);
                table.ForeignKey(
                    name: "operations_order_line_modifiers_order_line_id_fkey",
                    column: x => x.order_line_id,
                    principalTable: "operations_order_lines",
                    principalColumn: "id",
                    onDelete: ReferentialAction.Restrict);
            });

        migrationBuilder.CreateIndex(
            name: "IX_operations_branch_sold_out_modifiers_modifier_id",
            table: "operations_branch_sold_out_modifiers",
            column: "modifier_id");

        migrationBuilder.CreateIndex(
            name: "IX_operations_branch_variant_prices_variant_id",
            table: "operations_branch_variant_prices",
            column: "variant_id");

        migrationBuilder.CreateIndex(
            name: "IX_operations_menu_item_modifier_groups_group_id",
            table: "operations_menu_item_modifier_groups",
            column: "group_id");

        migrationBuilder.CreateIndex(
            name: "operations_modifier_groups_name_key",
            table: "operations_modifier_groups",
            column: "name",
            unique: true);

        migrationBuilder.CreateIndex(
            name: "operations_modifiers_group_name_key",
            table: "operations_modifiers",
            columns: new[] { "group_id", "name" },
            unique: true);

        migrationBuilder.CreateIndex(
            name: "operations_order_line_modifiers_modifier",
            table: "operations_order_line_modifiers",
            column: "modifier_id");

        migrationBuilder.CreateIndex(
            name: "operations_order_line_modifiers_modifier_key",
            table: "operations_order_line_modifiers",
            columns: new[] { "order_line_id", "modifier_id" },
            unique: true);

        migrationBuilder.CreateIndex(
            name: "operations_tables_branch_code_key",
            table: "operations_tables",
            columns: new[] { "branch_id", "code" },
            unique: true);
    }

    /// <inheritdoc />
    protected override void Down(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.DropTable(
            name: "operations_branch_sold_out_modifiers");

        migrationBuilder.DropTable(
            name: "operations_branch_variant_prices");

        migrationBuilder.DropTable(
            name: "operations_menu_item_modifier_groups");

        migrationBuilder.DropTable(
            name: "operations_order_line_modifiers");

        migrationBuilder.DropTable(
            name: "operations_tables");

        migrationBuilder.DropTable(
            name: "operations_modifiers");

        migrationBuilder.DropTable(
            name: "operations_modifier_groups");

        migrationBuilder.DropColumn(
            name: "sold_out",
            table: "operations_branch_menu_items");
    }
}
