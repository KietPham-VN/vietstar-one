using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata.Builders;

namespace Vietstar.Identity.Persistence;

// Mirrors crates/database/migrations/*identity*. Expression indexes (lower(name), COALESCE keys), CHECK
// constraints and cross-module keys live in the baseline SQL; the model maps tables, keys and plain indexes.

internal sealed class UserConfiguration : IEntityTypeConfiguration<UserRow>
{
    public void Configure(EntityTypeBuilder<UserRow> builder)
    {
        builder.ToTable("identity_users");
        builder.HasKey(x => x.Id);
        builder.Property(x => x.Id).ValueGeneratedNever();
        builder.Property(x => x.Username).UseCollation("C");
        builder.Property(x => x.Email).UseCollation("C");
        builder.Property(x => x.Version).IsConcurrencyToken();
        builder.HasIndex(x => x.Username).IsUnique().HasDatabaseName("identity_users_username_key");
        builder.HasIndex(x => x.Email).IsUnique().HasDatabaseName("identity_users_email_key");
        builder.HasIndex(x => new { x.Username, x.Id }).HasDatabaseName("identity_users_listing");
    }
}

internal sealed class PermissionConfiguration : IEntityTypeConfiguration<PermissionRow>
{
    public void Configure(EntityTypeBuilder<PermissionRow> builder)
    {
        builder.ToTable("identity_permissions");
        builder.HasKey(x => x.Code);
        builder.Property(x => x.Code).UseCollation("C");
    }
}

internal sealed class RoleConfiguration : IEntityTypeConfiguration<RoleRow>
{
    public void Configure(EntityTypeBuilder<RoleRow> builder)
    {
        builder.ToTable("identity_roles");
        builder.HasKey(x => x.Id);
        builder.Property(x => x.Id).ValueGeneratedNever();
        builder.Property(x => x.Version).IsConcurrencyToken();
        builder.HasAlternateKey(x => x.SystemKey).HasName("identity_roles_system_key_key");
    }
}

internal sealed class RolePermissionConfiguration : IEntityTypeConfiguration<RolePermissionRow>
{
    public void Configure(EntityTypeBuilder<RolePermissionRow> builder)
    {
        builder.ToTable("identity_role_permissions");
        builder.HasKey(x => new { x.RoleId, x.PermissionCode });
        builder.Property(x => x.PermissionCode).UseCollation("C");
        builder.HasOne<RoleRow>().WithMany().HasForeignKey(x => x.RoleId).HasConstraintName("identity_role_permissions_role_id_fkey")
            .OnDelete(DeleteBehavior.NoAction);
        builder.HasOne<PermissionRow>().WithMany().HasForeignKey(x => x.PermissionCode)
            .HasConstraintName("identity_role_permissions_permission_code_fkey").OnDelete(DeleteBehavior.NoAction);
        builder.HasIndex(x => x.PermissionCode).HasDatabaseName("identity_role_permissions_code");
    }
}

internal static class ScopedGrantMapping
{
    public static void Configure<T>(EntityTypeBuilder<T> builder, string table) where T : ScopedGrantRow
    {
        builder.ToTable(table);
        builder.HasKey(x => x.Id);
        builder.Property(x => x.Id).ValueGeneratedNever();
        builder.HasOne<UserRow>().WithMany().HasForeignKey(x => x.UserId).HasConstraintName($"{table}_user_id_fkey").OnDelete(DeleteBehavior.NoAction);
        builder.HasOne<UserRow>().WithMany().HasForeignKey(x => x.GrantedBy).HasConstraintName($"{table}_granted_by_fkey").OnDelete(DeleteBehavior.NoAction);
        builder.HasOne<UserRow>().WithMany().HasForeignKey(x => x.RevokedBy).HasConstraintName($"{table}_revoked_by_fkey").OnDelete(DeleteBehavior.NoAction);
        builder.HasIndex(x => x.UserId).HasDatabaseName($"{table}_user").HasFilter("(revoked_at IS NULL)");
    }
}

internal sealed class PermissionGrantConfiguration : IEntityTypeConfiguration<PermissionGrantRow>
{
    public void Configure(EntityTypeBuilder<PermissionGrantRow> builder)
    {
        ScopedGrantMapping.Configure(builder, "identity_permission_grants");
        builder.Property(x => x.PermissionCode).UseCollation("C");
        builder.HasOne<PermissionRow>().WithMany().HasForeignKey(x => x.PermissionCode)
            .HasConstraintName("identity_permission_grants_permission_code_fkey").OnDelete(DeleteBehavior.NoAction);
    }
}

internal sealed class RoleAssignmentConfiguration : IEntityTypeConfiguration<RoleAssignmentRow>
{
    public void Configure(EntityTypeBuilder<RoleAssignmentRow> builder)
    {
        ScopedGrantMapping.Configure(builder, "identity_role_assignments");
        builder.HasOne<RoleRow>().WithMany().HasForeignKey(x => x.RoleId)
            .HasConstraintName("identity_role_assignments_role_id_fkey").OnDelete(DeleteBehavior.NoAction);
        builder.HasIndex(x => x.RoleId).HasDatabaseName("identity_role_assignments_role").HasFilter("(revoked_at IS NULL)");
    }
}

internal sealed class SessionConfiguration : IEntityTypeConfiguration<SessionRow>
{
    public void Configure(EntityTypeBuilder<SessionRow> builder)
    {
        builder.ToTable("identity_sessions");
        builder.HasKey(x => x.Id);
        builder.Property(x => x.Id).ValueGeneratedNever();
        builder.Property(x => x.UserAgent).HasDefaultValue(string.Empty);
        builder.Property(x => x.ClientIp).HasColumnType("inet");
        builder.HasAlternateKey(x => x.TokenHash).HasName("identity_sessions_token_hash_key");
        builder.HasOne<UserRow>().WithMany().HasForeignKey(x => x.UserId).HasConstraintName("identity_sessions_user_id_fkey").OnDelete(DeleteBehavior.NoAction);
        builder.HasIndex(x => x.AbsoluteExpiresAt).HasDatabaseName("identity_sessions_expiry");
        builder.HasIndex(x => x.UserId).HasDatabaseName("identity_sessions_user_live").HasFilter("(revoked_at IS NULL)");
    }
}

internal sealed class PasswordTokenConfiguration : IEntityTypeConfiguration<PasswordTokenRow>
{
    public void Configure(EntityTypeBuilder<PasswordTokenRow> builder)
    {
        builder.ToTable("identity_password_tokens");
        builder.HasKey(x => x.Id);
        builder.Property(x => x.Id).ValueGeneratedNever();
        builder.HasAlternateKey(x => x.TokenHash).HasName("identity_password_tokens_token_hash_key");
        builder.HasOne<UserRow>().WithMany().HasForeignKey(x => x.UserId).HasConstraintName("identity_password_tokens_user_id_fkey").OnDelete(DeleteBehavior.NoAction);
        builder.HasIndex(x => x.ExpiresAt).HasDatabaseName("identity_password_tokens_expiry");
        builder.HasIndex(x => x.UserId).HasDatabaseName("identity_password_tokens_user_live").HasFilter("(consumed_at IS NULL)");
    }
}

internal sealed class AuthThrottleConfiguration : IEntityTypeConfiguration<AuthThrottleRow>
{
    public void Configure(EntityTypeBuilder<AuthThrottleRow> builder)
    {
        builder.ToTable("identity_auth_throttle");
        builder.HasKey(x => new { x.Bucket, x.KeyHash });
        builder.HasIndex(x => x.UpdatedAt).HasDatabaseName("identity_auth_throttle_updated");
    }
}
