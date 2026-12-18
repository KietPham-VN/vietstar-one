using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Vietstar.Migrations.Migrations;

/// <inheritdoc />
public partial class OperationsSlice : Migration
{
    /// <inheritdoc />
    protected override void Up(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.CreateTable(
            name: "operations_branches",
            columns: table => new
            {
                id = table.Column<Guid>(type: "uuid", nullable: false),
                code = table.Column<string>(type: "text", nullable: false, collation: "C"),
                name = table.Column<string>(type: "text", nullable: false),
                address = table.Column<string>(type: "text", nullable: false),
                time_zone = table.Column<string>(type: "text", nullable: false),
                status = table.Column<string>(type: "text", nullable: false),
                last_order_number = table.Column<long>(type: "bigint", nullable: false),
                version = table.Column<long>(type: "bigint", nullable: false),
                created_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false),
                updated_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false)
            },
            constraints: table =>
            {
                table.PrimaryKey("PK_operations_branches", x => x.id);
                table.CheckConstraint("operations_branches_code_check", "code ~ '^[A-Z0-9]{2,10}$'");
                table.CheckConstraint("operations_branches_last_order_number_check", "last_order_number >= 0");
                table.CheckConstraint("operations_branches_status_check", "status IN ('active', 'inactive')");
                table.CheckConstraint("operations_branches_text_check", "char_length(name) BETWEEN 1 AND 100 AND char_length(address) BETWEEN 1 AND 300");
                table.CheckConstraint("operations_branches_time_zone_check", "time_zone = 'Asia/Ho_Chi_Minh'");
            });

        migrationBuilder.CreateTable(
            name: "operations_ingredients",
            columns: table => new
            {
                id = table.Column<Guid>(type: "uuid", nullable: false),
                name = table.Column<string>(type: "text", nullable: false),
                base_unit = table.Column<string>(type: "text", nullable: false),
                kind = table.Column<string>(type: "text", nullable: false),
                status = table.Column<string>(type: "text", nullable: false),
                version = table.Column<long>(type: "bigint", nullable: false),
                created_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false),
                updated_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false)
            },
            constraints: table =>
            {
                table.PrimaryKey("PK_operations_ingredients", x => x.id);
                table.CheckConstraint("operations_ingredients_base_unit_check", "base_unit IN ('g', 'ml', 'piece')");
                table.CheckConstraint("operations_ingredients_kind_check", "kind IN ('raw')");
                table.CheckConstraint("operations_ingredients_name_check", "char_length(name) BETWEEN 1 AND 80");
                table.CheckConstraint("operations_ingredients_status_check", "status IN ('active', 'inactive')");
            });

        migrationBuilder.CreateTable(
            name: "operations_menu_categories",
            columns: table => new
            {
                id = table.Column<Guid>(type: "uuid", nullable: false),
                name = table.Column<string>(type: "text", nullable: false),
                position = table.Column<int>(type: "integer", nullable: false),
                status = table.Column<string>(type: "text", nullable: false),
                version = table.Column<long>(type: "bigint", nullable: false),
                created_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false),
                updated_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false)
            },
            constraints: table =>
            {
                table.PrimaryKey("PK_operations_menu_categories", x => x.id);
                table.CheckConstraint("operations_menu_categories_name_check", "char_length(name) BETWEEN 1 AND 60");
                table.CheckConstraint("operations_menu_categories_status_check", "status IN ('active', 'inactive')");
            });

        migrationBuilder.CreateTable(
            name: "operations_order_counters",
            columns: table => new
            {
                branch_id = table.Column<Guid>(type: "uuid", nullable: false),
                business_date = table.Column<DateOnly>(type: "date", nullable: false),
                last_ticket = table.Column<int>(type: "integer", nullable: false)
            },
            constraints: table =>
            {
                table.PrimaryKey("PK_operations_order_counters", x => new { x.branch_id, x.business_date });
                table.ForeignKey(
                    name: "operations_order_counters_branch_id_fkey",
                    column: x => x.branch_id,
                    principalTable: "operations_branches",
                    principalColumn: "id",
                    onDelete: ReferentialAction.Restrict);
            });

        migrationBuilder.CreateTable(
            name: "operations_shifts",
            columns: table => new
            {
                id = table.Column<Guid>(type: "uuid", nullable: false),
                branch_id = table.Column<Guid>(type: "uuid", nullable: false),
                status = table.Column<string>(type: "text", nullable: false),
                business_date = table.Column<DateOnly>(type: "date", nullable: false),
                opened_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false),
                opened_by = table.Column<Guid>(type: "uuid", nullable: false),
                opening_cash = table.Column<long>(type: "bigint", nullable: false),
                version = table.Column<long>(type: "bigint", nullable: false)
            },
            constraints: table =>
            {
                table.PrimaryKey("PK_operations_shifts", x => x.id);
                table.CheckConstraint("operations_shifts_opening_cash_check", "opening_cash BETWEEN 0 AND 10000000000");
                table.CheckConstraint("operations_shifts_status_check", "status IN ('open')");
                table.ForeignKey(
                    name: "operations_shifts_branch_id_fkey",
                    column: x => x.branch_id,
                    principalTable: "operations_branches",
                    principalColumn: "id",
                    onDelete: ReferentialAction.Restrict);
            });

        migrationBuilder.CreateTable(
            name: "operations_stock_balances",
            columns: table => new
            {
                branch_id = table.Column<Guid>(type: "uuid", nullable: false),
                ingredient_id = table.Column<Guid>(type: "uuid", nullable: false),
                quantity = table.Column<decimal>(type: "numeric(18,3)", precision: 18, scale: 3, nullable: false),
                updated_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false)
            },
            constraints: table =>
            {
                table.PrimaryKey("PK_operations_stock_balances", x => new { x.branch_id, x.ingredient_id });
                table.CheckConstraint("operations_stock_balances_quantity_check", "abs(quantity) <= 1000000000000");
                table.ForeignKey(
                    name: "operations_stock_balances_branch_id_fkey",
                    column: x => x.branch_id,
                    principalTable: "operations_branches",
                    principalColumn: "id",
                    onDelete: ReferentialAction.Restrict);
                table.ForeignKey(
                    name: "operations_stock_balances_ingredient_id_fkey",
                    column: x => x.ingredient_id,
                    principalTable: "operations_ingredients",
                    principalColumn: "id",
                    onDelete: ReferentialAction.Restrict);
            });

        migrationBuilder.CreateTable(
            name: "operations_stock_movements",
            columns: table => new
            {
                id = table.Column<Guid>(type: "uuid", nullable: false),
                branch_id = table.Column<Guid>(type: "uuid", nullable: false),
                ingredient_id = table.Column<Guid>(type: "uuid", nullable: false),
                movement_type = table.Column<string>(type: "text", nullable: false),
                quantity = table.Column<decimal>(type: "numeric(18,3)", precision: 18, scale: 3, nullable: false),
                balance_after = table.Column<decimal>(type: "numeric(18,3)", precision: 18, scale: 3, nullable: false),
                entered_quantity = table.Column<decimal>(type: "numeric(18,3)", precision: 18, scale: 3, nullable: true),
                entered_unit = table.Column<string>(type: "text", nullable: true),
                unit_cost = table.Column<decimal>(type: "numeric(18,6)", precision: 18, scale: 6, nullable: true),
                source_type = table.Column<string>(type: "text", nullable: false),
                source_id = table.Column<Guid>(type: "uuid", nullable: false),
                source_line_id = table.Column<Guid>(type: "uuid", nullable: true),
                recipe_id = table.Column<Guid>(type: "uuid", nullable: true),
                occurred_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false),
                recorded_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false),
                actor_id = table.Column<Guid>(type: "uuid", nullable: false),
                reference = table.Column<string>(type: "text", nullable: true),
                note = table.Column<string>(type: "text", nullable: true)
            },
            constraints: table =>
            {
                table.PrimaryKey("PK_operations_stock_movements", x => x.id);
                table.CheckConstraint("operations_stock_movements_quantity_check", "quantity <> 0 AND abs(quantity) <= 1000000000000");
                table.CheckConstraint("operations_stock_movements_receipt_check", "movement_type <> 'receipt' OR (quantity > 0 AND entered_quantity > 0 AND entered_unit IS NOT NULL AND unit_cost >= 0)");
                table.CheckConstraint("operations_stock_movements_text_check", "(reference IS NULL OR char_length(reference) <= 60) AND (note IS NULL OR char_length(note) <= 200)");
                table.CheckConstraint("operations_stock_movements_type_check", "movement_type IN ('receipt', 'sale_consumption')");
                table.CheckConstraint("operations_stock_movements_unit_cost_check", "unit_cost IS NULL OR unit_cost BETWEEN 0 AND 1000000000");
                table.ForeignKey(
                    name: "operations_stock_movements_branch_id_fkey",
                    column: x => x.branch_id,
                    principalTable: "operations_branches",
                    principalColumn: "id",
                    onDelete: ReferentialAction.Restrict);
                table.ForeignKey(
                    name: "operations_stock_movements_ingredient_id_fkey",
                    column: x => x.ingredient_id,
                    principalTable: "operations_ingredients",
                    principalColumn: "id",
                    onDelete: ReferentialAction.Restrict);
            });

        migrationBuilder.CreateTable(
            name: "operations_menu_items",
            columns: table => new
            {
                id = table.Column<Guid>(type: "uuid", nullable: false),
                category_id = table.Column<Guid>(type: "uuid", nullable: false),
                name = table.Column<string>(type: "text", nullable: false),
                status = table.Column<string>(type: "text", nullable: false),
                version = table.Column<long>(type: "bigint", nullable: false),
                created_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false),
                updated_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false)
            },
            constraints: table =>
            {
                table.PrimaryKey("PK_operations_menu_items", x => x.id);
                table.CheckConstraint("operations_menu_items_name_check", "char_length(name) BETWEEN 1 AND 80");
                table.CheckConstraint("operations_menu_items_status_check", "status IN ('active', 'inactive')");
                table.ForeignKey(
                    name: "operations_menu_items_category_id_fkey",
                    column: x => x.category_id,
                    principalTable: "operations_menu_categories",
                    principalColumn: "id",
                    onDelete: ReferentialAction.Restrict);
            });

        migrationBuilder.CreateTable(
            name: "operations_cash_entries",
            columns: table => new
            {
                id = table.Column<Guid>(type: "uuid", nullable: false),
                branch_id = table.Column<Guid>(type: "uuid", nullable: false),
                shift_id = table.Column<Guid>(type: "uuid", nullable: false),
                entry_type = table.Column<string>(type: "text", nullable: false),
                amount = table.Column<long>(type: "bigint", nullable: false),
                payment_id = table.Column<Guid>(type: "uuid", nullable: true),
                recorded_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false),
                actor_id = table.Column<Guid>(type: "uuid", nullable: false)
            },
            constraints: table =>
            {
                table.PrimaryKey("PK_operations_cash_entries", x => x.id);
                table.CheckConstraint("operations_cash_entries_amount_check", "amount >= 0 AND (entry_type <> 'cash_sale' OR payment_id IS NOT NULL)");
                table.CheckConstraint("operations_cash_entries_type_check", "entry_type IN ('opening', 'cash_sale')");
                table.ForeignKey(
                    name: "operations_cash_entries_branch_id_fkey",
                    column: x => x.branch_id,
                    principalTable: "operations_branches",
                    principalColumn: "id",
                    onDelete: ReferentialAction.Restrict);
                table.ForeignKey(
                    name: "operations_cash_entries_shift_id_fkey",
                    column: x => x.shift_id,
                    principalTable: "operations_shifts",
                    principalColumn: "id",
                    onDelete: ReferentialAction.Restrict);
            });

        migrationBuilder.CreateTable(
            name: "operations_orders",
            columns: table => new
            {
                id = table.Column<Guid>(type: "uuid", nullable: false),
                branch_id = table.Column<Guid>(type: "uuid", nullable: false),
                number = table.Column<long>(type: "bigint", nullable: false),
                business_date = table.Column<DateOnly>(type: "date", nullable: false),
                ticket = table.Column<int>(type: "integer", nullable: false),
                service_mode = table.Column<string>(type: "text", nullable: false),
                label = table.Column<string>(type: "text", nullable: true),
                payment_status = table.Column<string>(type: "text", nullable: false),
                total = table.Column<long>(type: "bigint", nullable: false),
                shift_id = table.Column<Guid>(type: "uuid", nullable: false),
                created_by = table.Column<Guid>(type: "uuid", nullable: false),
                created_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false),
                updated_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false),
                version = table.Column<long>(type: "bigint", nullable: false)
            },
            constraints: table =>
            {
                table.PrimaryKey("PK_operations_orders", x => x.id);
                table.CheckConstraint("operations_orders_label_check", "label IS NULL OR char_length(label) BETWEEN 1 AND 40");
                table.CheckConstraint("operations_orders_numbers_check", "number >= 1 AND ticket >= 1 AND total >= 0");
                table.CheckConstraint("operations_orders_payment_status_check", "payment_status IN ('unpaid', 'paid')");
                table.CheckConstraint("operations_orders_service_mode_check", "service_mode IN ('takeaway')");
                table.ForeignKey(
                    name: "operations_orders_branch_id_fkey",
                    column: x => x.branch_id,
                    principalTable: "operations_branches",
                    principalColumn: "id",
                    onDelete: ReferentialAction.Restrict);
                table.ForeignKey(
                    name: "operations_orders_shift_id_fkey",
                    column: x => x.shift_id,
                    principalTable: "operations_shifts",
                    principalColumn: "id",
                    onDelete: ReferentialAction.Restrict);
            });

        migrationBuilder.CreateTable(
            name: "operations_shift_participants",
            columns: table => new
            {
                shift_id = table.Column<Guid>(type: "uuid", nullable: false),
                user_id = table.Column<Guid>(type: "uuid", nullable: false),
                joined_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false)
            },
            constraints: table =>
            {
                table.PrimaryKey("PK_operations_shift_participants", x => new { x.shift_id, x.user_id });
                table.ForeignKey(
                    name: "operations_shift_participants_shift_id_fkey",
                    column: x => x.shift_id,
                    principalTable: "operations_shifts",
                    principalColumn: "id",
                    onDelete: ReferentialAction.Restrict);
            });

        migrationBuilder.CreateTable(
            name: "operations_branch_menu_items",
            columns: table => new
            {
                branch_id = table.Column<Guid>(type: "uuid", nullable: false),
                item_id = table.Column<Guid>(type: "uuid", nullable: false),
                listed_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false),
                listed_by = table.Column<Guid>(type: "uuid", nullable: false)
            },
            constraints: table =>
            {
                table.PrimaryKey("PK_operations_branch_menu_items", x => new { x.branch_id, x.item_id });
                table.ForeignKey(
                    name: "operations_branch_menu_items_branch_id_fkey",
                    column: x => x.branch_id,
                    principalTable: "operations_branches",
                    principalColumn: "id",
                    onDelete: ReferentialAction.Restrict);
                table.ForeignKey(
                    name: "operations_branch_menu_items_item_id_fkey",
                    column: x => x.item_id,
                    principalTable: "operations_menu_items",
                    principalColumn: "id",
                    onDelete: ReferentialAction.Restrict);
            });

        migrationBuilder.CreateTable(
            name: "operations_menu_variants",
            columns: table => new
            {
                id = table.Column<Guid>(type: "uuid", nullable: false),
                item_id = table.Column<Guid>(type: "uuid", nullable: false),
                name = table.Column<string>(type: "text", nullable: false),
                default_price = table.Column<long>(type: "bigint", nullable: false),
                position = table.Column<int>(type: "integer", nullable: false),
                status = table.Column<string>(type: "text", nullable: false)
            },
            constraints: table =>
            {
                table.PrimaryKey("PK_operations_menu_variants", x => x.id);
                table.CheckConstraint("operations_menu_variants_name_check", "char_length(name) <= 30");
                table.CheckConstraint("operations_menu_variants_price_check", "default_price BETWEEN 0 AND 100000000");
                table.CheckConstraint("operations_menu_variants_status_check", "status IN ('active', 'inactive')");
                table.ForeignKey(
                    name: "operations_menu_variants_item_id_fkey",
                    column: x => x.item_id,
                    principalTable: "operations_menu_items",
                    principalColumn: "id",
                    onDelete: ReferentialAction.Restrict);
            });

        migrationBuilder.CreateTable(
            name: "operations_payments",
            columns: table => new
            {
                id = table.Column<Guid>(type: "uuid", nullable: false),
                branch_id = table.Column<Guid>(type: "uuid", nullable: false),
                order_id = table.Column<Guid>(type: "uuid", nullable: false),
                method = table.Column<string>(type: "text", nullable: false),
                status = table.Column<string>(type: "text", nullable: false),
                amount = table.Column<long>(type: "bigint", nullable: false),
                received = table.Column<long>(type: "bigint", nullable: false),
                change = table.Column<long>(type: "bigint", nullable: false),
                shift_id = table.Column<Guid>(type: "uuid", nullable: false),
                cashier_id = table.Column<Guid>(type: "uuid", nullable: false),
                business_date = table.Column<DateOnly>(type: "date", nullable: false),
                succeeded_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false)
            },
            constraints: table =>
            {
                table.PrimaryKey("PK_operations_payments", x => x.id);
                table.CheckConstraint("operations_payments_amounts_check", "amount >= 0 AND received >= amount AND change = received - amount");
                table.CheckConstraint("operations_payments_method_check", "method IN ('cash')");
                table.CheckConstraint("operations_payments_status_check", "status IN ('succeeded')");
                table.ForeignKey(
                    name: "operations_payments_branch_id_fkey",
                    column: x => x.branch_id,
                    principalTable: "operations_branches",
                    principalColumn: "id",
                    onDelete: ReferentialAction.Restrict);
                table.ForeignKey(
                    name: "operations_payments_order_id_fkey",
                    column: x => x.order_id,
                    principalTable: "operations_orders",
                    principalColumn: "id",
                    onDelete: ReferentialAction.Restrict);
                table.ForeignKey(
                    name: "operations_payments_shift_id_fkey",
                    column: x => x.shift_id,
                    principalTable: "operations_shifts",
                    principalColumn: "id",
                    onDelete: ReferentialAction.Restrict);
            });

        migrationBuilder.CreateTable(
            name: "operations_order_lines",
            columns: table => new
            {
                id = table.Column<Guid>(type: "uuid", nullable: false),
                order_id = table.Column<Guid>(type: "uuid", nullable: false),
                branch_id = table.Column<Guid>(type: "uuid", nullable: false),
                line_no = table.Column<int>(type: "integer", nullable: false),
                variant_id = table.Column<Guid>(type: "uuid", nullable: false),
                item_name = table.Column<string>(type: "text", nullable: false),
                variant_name = table.Column<string>(type: "text", nullable: false),
                unit_price = table.Column<long>(type: "bigint", nullable: false),
                quantity = table.Column<int>(type: "integer", nullable: false),
                amount = table.Column<long>(type: "bigint", nullable: false),
                note = table.Column<string>(type: "text", nullable: true),
                status = table.Column<string>(type: "text", nullable: false),
                created_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false),
                created_by = table.Column<Guid>(type: "uuid", nullable: false),
                preparation_started_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: true),
                preparation_started_by = table.Column<Guid>(type: "uuid", nullable: true),
                recipe_id = table.Column<Guid>(type: "uuid", nullable: true),
                prepared_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: true),
                prepared_by = table.Column<Guid>(type: "uuid", nullable: true),
                served_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: true),
                served_by = table.Column<Guid>(type: "uuid", nullable: true),
                served_business_date = table.Column<DateOnly>(type: "date", nullable: true),
                version = table.Column<long>(type: "bigint", nullable: false)
            },
            constraints: table =>
            {
                table.PrimaryKey("PK_operations_order_lines", x => x.id);
                table.CheckConstraint("operations_order_lines_amount_check", "unit_price >= 0 AND amount = unit_price * quantity");
                table.CheckConstraint("operations_order_lines_note_check", "note IS NULL OR char_length(note) BETWEEN 1 AND 140");
                table.CheckConstraint("operations_order_lines_quantity_check", "quantity BETWEEN 1 AND 99");
                table.CheckConstraint("operations_order_lines_served_check", "(status = 'served') = (served_at IS NOT NULL AND served_business_date IS NOT NULL)");
                table.CheckConstraint("operations_order_lines_status_check", "status IN ('created', 'preparing', 'prepared', 'served')");
                table.ForeignKey(
                    name: "operations_order_lines_branch_id_fkey",
                    column: x => x.branch_id,
                    principalTable: "operations_branches",
                    principalColumn: "id",
                    onDelete: ReferentialAction.Restrict);
                table.ForeignKey(
                    name: "operations_order_lines_order_id_fkey",
                    column: x => x.order_id,
                    principalTable: "operations_orders",
                    principalColumn: "id",
                    onDelete: ReferentialAction.Restrict);
                table.ForeignKey(
                    name: "operations_order_lines_variant_id_fkey",
                    column: x => x.variant_id,
                    principalTable: "operations_menu_variants",
                    principalColumn: "id",
                    onDelete: ReferentialAction.Restrict);
            });

        migrationBuilder.CreateTable(
            name: "operations_recipes",
            columns: table => new
            {
                id = table.Column<Guid>(type: "uuid", nullable: false),
                variant_id = table.Column<Guid>(type: "uuid", nullable: false),
                version = table.Column<int>(type: "integer", nullable: false),
                published_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false),
                published_by = table.Column<Guid>(type: "uuid", nullable: false)
            },
            constraints: table =>
            {
                table.PrimaryKey("PK_operations_recipes", x => x.id);
                table.CheckConstraint("operations_recipes_version_check", "version >= 1");
                table.ForeignKey(
                    name: "operations_recipes_variant_id_fkey",
                    column: x => x.variant_id,
                    principalTable: "operations_menu_variants",
                    principalColumn: "id",
                    onDelete: ReferentialAction.Restrict);
            });

        migrationBuilder.CreateTable(
            name: "operations_recipe_lines",
            columns: table => new
            {
                recipe_id = table.Column<Guid>(type: "uuid", nullable: false),
                line_no = table.Column<int>(type: "integer", nullable: false),
                ingredient_id = table.Column<Guid>(type: "uuid", nullable: false),
                quantity = table.Column<decimal>(type: "numeric(18,3)", precision: 18, scale: 3, nullable: false)
            },
            constraints: table =>
            {
                table.PrimaryKey("PK_operations_recipe_lines", x => new { x.recipe_id, x.line_no });
                table.CheckConstraint("operations_recipe_lines_quantity_check", "quantity > 0 AND quantity <= 1000000");
                table.ForeignKey(
                    name: "operations_recipe_lines_ingredient_id_fkey",
                    column: x => x.ingredient_id,
                    principalTable: "operations_ingredients",
                    principalColumn: "id",
                    onDelete: ReferentialAction.Restrict);
                table.ForeignKey(
                    name: "operations_recipe_lines_recipe_id_fkey",
                    column: x => x.recipe_id,
                    principalTable: "operations_recipes",
                    principalColumn: "id",
                    onDelete: ReferentialAction.Restrict);
            });

        migrationBuilder.CreateIndex(
            name: "IX_operations_branch_menu_items_item_id",
            table: "operations_branch_menu_items",
            column: "item_id");

        migrationBuilder.CreateIndex(
            name: "operations_branches_code_key",
            table: "operations_branches",
            column: "code",
            unique: true);

        migrationBuilder.CreateIndex(
            name: "IX_operations_cash_entries_branch_id",
            table: "operations_cash_entries",
            column: "branch_id");

        migrationBuilder.CreateIndex(
            name: "operations_cash_entries_payment_key",
            table: "operations_cash_entries",
            column: "payment_id",
            unique: true,
            filter: "(payment_id IS NOT NULL)");

        migrationBuilder.CreateIndex(
            name: "operations_cash_entries_shift",
            table: "operations_cash_entries",
            columns: new[] { "shift_id", "id" });

        migrationBuilder.CreateIndex(
            name: "operations_ingredients_name_key",
            table: "operations_ingredients",
            column: "name",
            unique: true);

        migrationBuilder.CreateIndex(
            name: "operations_menu_categories_name_key",
            table: "operations_menu_categories",
            column: "name",
            unique: true);

        migrationBuilder.CreateIndex(
            name: "IX_operations_menu_items_category_id",
            table: "operations_menu_items",
            column: "category_id");

        migrationBuilder.CreateIndex(
            name: "operations_menu_items_name_key",
            table: "operations_menu_items",
            column: "name",
            unique: true);

        migrationBuilder.CreateIndex(
            name: "operations_menu_variants_item_name_key",
            table: "operations_menu_variants",
            columns: new[] { "item_id", "name" },
            unique: true);

        migrationBuilder.CreateIndex(
            name: "IX_operations_order_lines_variant_id",
            table: "operations_order_lines",
            column: "variant_id");

        migrationBuilder.CreateIndex(
            name: "operations_order_lines_order_line_key",
            table: "operations_order_lines",
            columns: new[] { "order_id", "line_no" },
            unique: true);

        migrationBuilder.CreateIndex(
            name: "operations_order_lines_served",
            table: "operations_order_lines",
            columns: new[] { "branch_id", "served_business_date" });

        migrationBuilder.CreateIndex(
            name: "IX_operations_orders_shift_id",
            table: "operations_orders",
            column: "shift_id");

        migrationBuilder.CreateIndex(
            name: "operations_orders_branch_number_key",
            table: "operations_orders",
            columns: new[] { "branch_id", "number" },
            unique: true);

        migrationBuilder.CreateIndex(
            name: "operations_orders_branch_ticket_key",
            table: "operations_orders",
            columns: new[] { "branch_id", "business_date", "ticket" },
            unique: true);

        migrationBuilder.CreateIndex(
            name: "IX_operations_payments_shift_id",
            table: "operations_payments",
            column: "shift_id");

        migrationBuilder.CreateIndex(
            name: "operations_payments_branch_date",
            table: "operations_payments",
            columns: new[] { "branch_id", "business_date" });

        migrationBuilder.CreateIndex(
            name: "operations_payments_one_active_per_order",
            table: "operations_payments",
            column: "order_id",
            unique: true,
            filter: "(status = ANY (ARRAY['pending'::text, 'succeeded'::text]))");

        migrationBuilder.CreateIndex(
            name: "IX_operations_recipe_lines_ingredient_id",
            table: "operations_recipe_lines",
            column: "ingredient_id");

        migrationBuilder.CreateIndex(
            name: "operations_recipe_lines_ingredient_key",
            table: "operations_recipe_lines",
            columns: new[] { "recipe_id", "ingredient_id" },
            unique: true);

        migrationBuilder.CreateIndex(
            name: "operations_recipes_variant_version_key",
            table: "operations_recipes",
            columns: new[] { "variant_id", "version" },
            unique: true);

        migrationBuilder.CreateIndex(
            name: "operations_shifts_one_open_per_branch",
            table: "operations_shifts",
            column: "branch_id",
            unique: true,
            filter: "(status = 'open'::text)");

        migrationBuilder.CreateIndex(
            name: "IX_operations_stock_balances_ingredient_id",
            table: "operations_stock_balances",
            column: "ingredient_id");

        migrationBuilder.CreateIndex(
            name: "IX_operations_stock_movements_ingredient_id",
            table: "operations_stock_movements",
            column: "ingredient_id");

        migrationBuilder.CreateIndex(
            name: "operations_stock_movements_consumption_key",
            table: "operations_stock_movements",
            columns: new[] { "source_line_id", "ingredient_id" },
            unique: true,
            filter: "(movement_type = 'sale_consumption'::text)");

        migrationBuilder.CreateIndex(
            name: "operations_stock_movements_history",
            table: "operations_stock_movements",
            columns: new[] { "branch_id", "ingredient_id", "id" },
            descending: new[] { false, false, true });
    }

    /// <inheritdoc />
    protected override void Down(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.DropTable(
            name: "operations_branch_menu_items");

        migrationBuilder.DropTable(
            name: "operations_cash_entries");

        migrationBuilder.DropTable(
            name: "operations_order_counters");

        migrationBuilder.DropTable(
            name: "operations_order_lines");

        migrationBuilder.DropTable(
            name: "operations_payments");

        migrationBuilder.DropTable(
            name: "operations_recipe_lines");

        migrationBuilder.DropTable(
            name: "operations_shift_participants");

        migrationBuilder.DropTable(
            name: "operations_stock_balances");

        migrationBuilder.DropTable(
            name: "operations_stock_movements");

        migrationBuilder.DropTable(
            name: "operations_orders");

        migrationBuilder.DropTable(
            name: "operations_recipes");

        migrationBuilder.DropTable(
            name: "operations_ingredients");

        migrationBuilder.DropTable(
            name: "operations_shifts");

        migrationBuilder.DropTable(
            name: "operations_menu_variants");

        migrationBuilder.DropTable(
            name: "operations_branches");

        migrationBuilder.DropTable(
            name: "operations_menu_items");

        migrationBuilder.DropTable(
            name: "operations_menu_categories");
    }
}
