using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Vietstar.Migrations.Migrations;

/// <inheritdoc />
[SchemaPhase(SchemaPhase.Contract, "Previous releases interpret the new batch movements as sale consumption.")]
public partial class OperationsCoffeeBatches : Migration
{
    /// <inheritdoc />
    protected override void Up(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.DropCheckConstraint(
            name: "operations_stock_movements_type_check",
            table: "operations_stock_movements");

        migrationBuilder.AddCheckConstraint(
            name: "operations_stock_movements_batch_check",
            table: "operations_stock_movements",
            sql: "movement_type NOT IN ('batch_consumption', 'batch_production') OR\n(source_type = 'coffee_batch' AND\n ((movement_type = 'batch_consumption' AND quantity < 0) OR (movement_type = 'batch_production' AND quantity > 0)))");

        migrationBuilder.AddCheckConstraint(
            name: "operations_stock_movements_type_check",
            table: "operations_stock_movements",
            sql: "movement_type IN ('receipt', 'sale_consumption', 'batch_consumption', 'batch_production')");
    }

    /// <inheritdoc />
    protected override void Down(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.DropCheckConstraint(
            name: "operations_stock_movements_batch_check",
            table: "operations_stock_movements");

        migrationBuilder.DropCheckConstraint(
            name: "operations_stock_movements_type_check",
            table: "operations_stock_movements");

        migrationBuilder.AddCheckConstraint(
            name: "operations_stock_movements_type_check",
            table: "operations_stock_movements",
            sql: "movement_type IN ('receipt', 'sale_consumption')");
    }
}
