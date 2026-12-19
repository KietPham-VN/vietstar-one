using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Vietstar.Migrations.Migrations;

/// <summary>
/// ADR 0015: the audit record gains its branch, outcome, reason code, note and typed detail. Every column is nullable or
/// has a constant default, and every check passes for NULL and the default, so the previous release's inserts (which
/// leave the columns out) and its reads are unchanged.
/// </summary>
[SchemaPhase(SchemaPhase.Expand, "Adds nullable or defaulted audit columns; their checks accept the rows the previous release writes.")]
public partial class OperationsBranchAccess : Migration
{
    /// <inheritdoc />
    protected override void Up(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.AddColumn<Guid>(
            name: "branch_id",
            table: "audit_records",
            type: "uuid",
            nullable: true);

        migrationBuilder.AddColumn<string>(
            name: "detail",
            table: "audit_records",
            type: "jsonb",
            nullable: true);

        migrationBuilder.AddColumn<string>(
            name: "note",
            table: "audit_records",
            type: "text",
            nullable: true);

        migrationBuilder.AddColumn<string>(
            name: "outcome",
            table: "audit_records",
            type: "text",
            nullable: false,
            defaultValue: "succeeded",
            collation: "C");

        migrationBuilder.AddColumn<string>(
            name: "reason_code",
            table: "audit_records",
            type: "text",
            nullable: true,
            collation: "C");

        migrationBuilder.CreateIndex(
            name: "audit_records_branch_recent",
            table: "audit_records",
            columns: new[] { "branch_id", "occurred_at", "id" },
            descending: new[] { false, true, true },
            filter: "branch_id IS NOT NULL");

        migrationBuilder.AddCheckConstraint(
            name: "audit_records_detail_check",
            table: "audit_records",
            sql: "jsonb_typeof(detail) = 'object' AND octet_length(detail::text) <= 4096");

        migrationBuilder.AddCheckConstraint(
            name: "audit_records_note_check",
            table: "audit_records",
            sql: "char_length(note) BETWEEN 1 AND 200");

        migrationBuilder.AddCheckConstraint(
            name: "audit_records_outcome_check",
            table: "audit_records",
            sql: "outcome IN ('succeeded', 'denied')");

        migrationBuilder.AddCheckConstraint(
            name: "audit_records_reason_code_check",
            table: "audit_records",
            sql: "reason_code ~ '^[a-z][a-z0-9_]{0,49}$'");
    }

    /// <inheritdoc />
    protected override void Down(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.DropIndex(
            name: "audit_records_branch_recent",
            table: "audit_records");

        migrationBuilder.DropCheckConstraint(
            name: "audit_records_detail_check",
            table: "audit_records");

        migrationBuilder.DropCheckConstraint(
            name: "audit_records_note_check",
            table: "audit_records");

        migrationBuilder.DropCheckConstraint(
            name: "audit_records_outcome_check",
            table: "audit_records");

        migrationBuilder.DropCheckConstraint(
            name: "audit_records_reason_code_check",
            table: "audit_records");

        migrationBuilder.DropColumn(
            name: "branch_id",
            table: "audit_records");

        migrationBuilder.DropColumn(
            name: "detail",
            table: "audit_records");

        migrationBuilder.DropColumn(
            name: "note",
            table: "audit_records");

        migrationBuilder.DropColumn(
            name: "outcome",
            table: "audit_records");

        migrationBuilder.DropColumn(
            name: "reason_code",
            table: "audit_records");
    }
}
