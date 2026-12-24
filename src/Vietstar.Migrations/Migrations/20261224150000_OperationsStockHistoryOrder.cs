using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Vietstar.Migrations.Migrations;

/// <summary>
/// The stock history is ordered by the time a movement happened, then its identifier (a receipt may be dated in the
/// past), so its index follows that order instead of the identifier alone. Same name, and a plain index, so the
/// previous release still works. It is built inside the migration's transaction, which holds off stock movements for the
/// build.
/// </summary>
public partial class OperationsStockHistoryOrder : Migration
{
    /// <inheritdoc />
    protected override void Up(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.DropIndex(
            name: "operations_stock_movements_history",
            table: "operations_stock_movements");

        migrationBuilder.CreateIndex(
            name: "operations_stock_movements_history",
            table: "operations_stock_movements",
            columns: new[] { "branch_id", "ingredient_id", "occurred_at", "id" },
            descending: new[] { false, false, true, true });
    }

    /// <inheritdoc />
    protected override void Down(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.DropIndex(
            name: "operations_stock_movements_history",
            table: "operations_stock_movements");

        migrationBuilder.CreateIndex(
            name: "operations_stock_movements_history",
            table: "operations_stock_movements",
            columns: new[] { "branch_id", "ingredient_id", "id" },
            descending: new[] { false, false, true });
    }
}
