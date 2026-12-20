using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Vietstar.Migrations.Migrations;

/// <summary>
/// Website leads: the requests visitors leave on the public site to be contacted, and the consent wording of each
/// version the site shows (the first one seeded here). New tables only, so the previous release is unaffected.
/// </summary>
[SchemaPhase(SchemaPhase.Expand, "Creates two new tables and seeds the first consent wording into the new consent table; nothing the previous release reads or writes changes.")]
public partial class CatalogLeads : Migration
{
    /// <summary>The first consent wording shown by the website form. Never edit it: add a new version instead.</summary>
    public const string FirstConsentVersion = "2026-12-v1";

    public const string FirstConsentText =
        "Tôi đồng ý để Vietstar liên hệ với tôi qua số điện thoại này, kể cả qua Zalo, để tư vấn theo yêu cầu. "
        + "Thông tin được lưu tối đa 6 tháng; tôi có thể yêu cầu xoá bất cứ lúc nào bằng cách liên hệ cửa hàng.";

    /// <inheritdoc />
    protected override void Up(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.CreateTable(
            name: "catalog_lead_consents",
            columns: table => new
            {
                version = table.Column<string>(type: "text", nullable: false, collation: "C"),
                text = table.Column<string>(type: "text", nullable: false),
                effective_from = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false)
            },
            constraints: table =>
            {
                table.PrimaryKey("PK_catalog_lead_consents", x => x.version);
                table.CheckConstraint("catalog_lead_consents_text_check", "char_length(text) BETWEEN 1 AND 1000");
                table.CheckConstraint("catalog_lead_consents_version_check", "version ~ '^[0-9a-z-]{1,40}$'");
            });

        migrationBuilder.CreateTable(
            name: "catalog_leads",
            columns: table => new
            {
                id = table.Column<Guid>(type: "uuid", nullable: false),
                name = table.Column<string>(type: "text", nullable: false),
                phone = table.Column<string>(type: "text", nullable: false, collation: "C"),
                note = table.Column<string>(type: "text", nullable: false),
                source = table.Column<string>(type: "text", nullable: false),
                consent_version = table.Column<string>(type: "text", nullable: false, collation: "C"),
                consented_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false),
                expires_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false),
                zalo_status = table.Column<string>(type: "text", nullable: false),
                zalo_checked_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: true),
                zalo_checked_by = table.Column<Guid>(type: "uuid", nullable: true),
                contacted_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: true),
                contacted_by = table.Column<Guid>(type: "uuid", nullable: true),
                version = table.Column<long>(type: "bigint", nullable: false),
                created_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false),
                updated_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false)
            },
            constraints: table =>
            {
                table.PrimaryKey("PK_catalog_leads", x => x.id);
                table.CheckConstraint("catalog_leads_contacted_check", "(contacted_at IS NULL) = (contacted_by IS NULL)");
                table.CheckConstraint("catalog_leads_expiry_check", "expires_at > consented_at");
                table.CheckConstraint("catalog_leads_name_check", "char_length(name) BETWEEN 1 AND 100");
                table.CheckConstraint("catalog_leads_note_check", "char_length(note) <= 1000");
                table.CheckConstraint("catalog_leads_phone_check", "phone ~ '^[0-9]{8,15}$'");
                table.CheckConstraint("catalog_leads_source_check", "source IN ('contact_page', 'home_page')");
                table.CheckConstraint("catalog_leads_version_check", "version >= 1");
                table.CheckConstraint("catalog_leads_zalo_checked_check", "(zalo_status = 'unchecked') = (zalo_checked_at IS NULL) AND (zalo_checked_at IS NULL) = (zalo_checked_by IS NULL)");
                table.CheckConstraint("catalog_leads_zalo_status_check", "zalo_status IN ('unchecked', 'found', 'not_found')");
                table.ForeignKey(
                    name: "catalog_leads_consent_version_fkey",
                    column: x => x.consent_version,
                    principalTable: "catalog_lead_consents",
                    principalColumn: "version",
                    onDelete: ReferentialAction.Restrict);
            });

        migrationBuilder.CreateIndex(
            name: "catalog_lead_consents_effective_from_key",
            table: "catalog_lead_consents",
            column: "effective_from",
            unique: true);

        migrationBuilder.CreateIndex(
            name: "catalog_leads_expiry",
            table: "catalog_leads",
            columns: new[] { "expires_at", "id" });

        migrationBuilder.CreateIndex(
            name: "catalog_leads_listing",
            table: "catalog_leads",
            columns: new[] { "created_at", "id" },
            descending: new bool[0]);

        migrationBuilder.CreateIndex(
            name: "catalog_leads_phone_recent",
            table: "catalog_leads",
            columns: new[] { "phone", "created_at" });

        migrationBuilder.CreateIndex(
            name: "IX_catalog_leads_consent_version",
            table: "catalog_leads",
            column: "consent_version");

        migrationBuilder.InsertData(
            table: "catalog_lead_consents",
            columns: ["version", "text", "effective_from"],
            values: new object[] { FirstConsentVersion, FirstConsentText, new DateTimeOffset(2026, 12, 20, 0, 0, 0, TimeSpan.Zero) });
    }

    /// <inheritdoc />
    protected override void Down(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.DropTable(
            name: "catalog_leads");

        migrationBuilder.DropTable(
            name: "catalog_lead_consents");
    }
}
