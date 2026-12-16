using System;
using Microsoft.EntityFrameworkCore.Migrations;
using Npgsql.EntityFrameworkCore.PostgreSQL.Metadata;

#nullable disable

namespace Vietstar.Migrations.Migrations;

/// <inheritdoc />
[SchemaPhase(SchemaPhase.Expand, "New tables; the raw SQL only drops a CHECK and widens the revocation reasons, so the previous release keeps working.")]
public partial class ExternalIdentity : Migration
{
    /// <inheritdoc />
    protected override void Up(MigrationBuilder migrationBuilder)
    {
        // Keycloak owns credentials: active accounts no longer need a local password hash. The column, the
        // legacy password tokens and the throttle table stay for the rollback path (additive change only).
        migrationBuilder.Sql("ALTER TABLE identity_users DROP CONSTRAINT identity_users_check");
        // Sessions can now also end at the identity provider. Old values stay valid for the Rust release.
        migrationBuilder.Sql("ALTER TABLE identity_sessions DROP CONSTRAINT identity_sessions_revoked_reason_check");
        migrationBuilder.Sql("""
            ALTER TABLE identity_sessions ADD CONSTRAINT identity_sessions_revoked_reason_check CHECK (revoked_reason IN (
                'logout', 'logout_all', 'revoked_by_user', 'revoked_by_admin', 'password_changed',
                'password_reset', 'account_disabled', 'session_replaced', 'idp_logout', 'idp_session_ended'
            ))
            """);

        migrationBuilder.CreateTable(
            name: "identity_data_protection_keys",
            columns: table => new
            {
                id = table.Column<int>(type: "integer", nullable: false)
                    .Annotation("Npgsql:ValueGenerationStrategy", NpgsqlValueGenerationStrategy.IdentityAlwaysColumn),
                friendly_name = table.Column<string>(type: "text", nullable: true),
                xml = table.Column<string>(type: "text", nullable: true)
            },
            constraints: table =>
            {
                table.PrimaryKey("PK_identity_data_protection_keys", x => x.id);
            });

        migrationBuilder.CreateTable(
            name: "identity_external_identities",
            columns: table => new
            {
                issuer = table.Column<string>(type: "text", nullable: false, collation: "C"),
                subject = table.Column<string>(type: "text", nullable: false, collation: "C"),
                user_id = table.Column<Guid>(type: "uuid", nullable: false),
                linked_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false),
                last_login_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: true)
            },
            constraints: table =>
            {
                table.PrimaryKey("PK_identity_external_identities", x => new { x.issuer, x.subject });
                table.CheckConstraint("identity_external_identities_text_check", "char_length(issuer) BETWEEN 1 AND 512 AND char_length(subject) BETWEEN 1 AND 255");
                table.ForeignKey(
                    name: "identity_external_identities_user_id_fkey",
                    column: x => x.user_id,
                    principalTable: "identity_users",
                    principalColumn: "id");
            });

        migrationBuilder.CreateTable(
            name: "identity_logout_tokens",
            columns: table => new
            {
                issuer = table.Column<string>(type: "text", nullable: false, collation: "C"),
                token_id = table.Column<string>(type: "text", nullable: false, collation: "C"),
                expires_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false),
                received_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false)
            },
            constraints: table =>
            {
                table.PrimaryKey("PK_identity_logout_tokens", x => new { x.issuer, x.token_id });
            });

        migrationBuilder.CreateTable(
            name: "identity_oidc_sessions",
            columns: table => new
            {
                session_id = table.Column<Guid>(type: "uuid", nullable: false),
                issuer = table.Column<string>(type: "text", nullable: false, collation: "C"),
                subject = table.Column<string>(type: "text", nullable: false, collation: "C"),
                idp_session_id = table.Column<string>(type: "text", nullable: true, collation: "C"),
                protected_tokens = table.Column<string>(type: "text", nullable: false),
                access_expires_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false),
                refreshed_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false),
                refresh_claimed_until = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: true)
            },
            constraints: table =>
            {
                table.PrimaryKey("PK_identity_oidc_sessions", x => x.session_id);
                table.ForeignKey(
                    name: "identity_oidc_sessions_session_id_fkey",
                    column: x => x.session_id,
                    principalTable: "identity_sessions",
                    principalColumn: "id",
                    onDelete: ReferentialAction.Cascade);
            });

        migrationBuilder.CreateIndex(
            name: "identity_external_identities_user_issuer_key",
            table: "identity_external_identities",
            columns: new[] { "user_id", "issuer" },
            unique: true);

        migrationBuilder.CreateIndex(
            name: "identity_logout_tokens_expiry",
            table: "identity_logout_tokens",
            column: "expires_at");

        migrationBuilder.CreateIndex(
            name: "identity_oidc_sessions_idp_session",
            table: "identity_oidc_sessions",
            columns: new[] { "issuer", "idp_session_id" });

        migrationBuilder.CreateIndex(
            name: "identity_oidc_sessions_subject",
            table: "identity_oidc_sessions",
            columns: new[] { "issuer", "subject" });
    }

    /// <inheritdoc />
    protected override void Down(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.Sql("ALTER TABLE identity_sessions DROP CONSTRAINT identity_sessions_revoked_reason_check");
        migrationBuilder.Sql("""
            ALTER TABLE identity_sessions ADD CONSTRAINT identity_sessions_revoked_reason_check CHECK (revoked_reason IN (
                'logout', 'logout_all', 'revoked_by_user', 'revoked_by_admin', 'password_changed',
                'password_reset', 'account_disabled', 'session_replaced'
            )) NOT VALID
            """);
        migrationBuilder.Sql("ALTER TABLE identity_users ADD CONSTRAINT identity_users_check CHECK (status <> 'active' OR password_hash IS NOT NULL) NOT VALID");

        migrationBuilder.DropTable(
            name: "identity_data_protection_keys");

        migrationBuilder.DropTable(
            name: "identity_external_identities");

        migrationBuilder.DropTable(
            name: "identity_logout_tokens");

        migrationBuilder.DropTable(
            name: "identity_oidc_sessions");
    }
}
