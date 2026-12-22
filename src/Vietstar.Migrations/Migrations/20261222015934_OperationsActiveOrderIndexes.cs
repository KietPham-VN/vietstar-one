using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Vietstar.Migrations.Migrations;

/// <summary>
/// Two partial indexes for the POS order board: the unpaid orders
/// and the lines not yet served, a handful beside a branch's history. Plain indexes, so the previous release is
/// unaffected. They are built inside the migration's transaction, which holds off writes to the two tables for the
/// build: about 0.2 s at a million orders (docs/audits/application-performance-phase-2-results.md).
/// </summary>
public partial class OperationsActiveOrderIndexes : Migration
{
    /// <inheritdoc />
    protected override void Up(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.CreateIndex(
            name: "operations_orders_unpaid",
            table: "operations_orders",
            columns: new[] { "branch_id", "number" },
            filter: "(payment_status = 'unpaid'::text)");

        migrationBuilder.CreateIndex(
            name: "operations_order_lines_unserved",
            table: "operations_order_lines",
            columns: new[] { "branch_id", "order_id" },
            filter: "(status <> 'served'::text)");
    }

    /// <inheritdoc />
    protected override void Down(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.DropIndex(
            name: "operations_orders_unpaid",
            table: "operations_orders");

        migrationBuilder.DropIndex(
            name: "operations_order_lines_unserved",
            table: "operations_order_lines");
    }
}
