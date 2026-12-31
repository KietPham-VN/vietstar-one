using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata.Builders;

namespace Vietstar.Catalog.Persistence;

// Mirrors 213da57:crates/database/migrations/*catalog*. The search_text generation expression, trigram index, CHECK
// constraints, the deferrable (product_id, position) key and the keys to identity_users live in the baseline SQL.

internal sealed class ProductConfiguration : IEntityTypeConfiguration<ProductRow>
{
    public void Configure(EntityTypeBuilder<ProductRow> builder)
    {
        builder.ToTable("catalog_products");
        builder.HasKey(x => x.Id);
        builder.Property(x => x.Id).ValueGeneratedNever();
        builder.Property(x => x.Slug).UseCollation("C");
        builder.Property(x => x.Specifications).HasColumnType("jsonb");
        builder.Property(x => x.Version).IsConcurrencyToken();
        builder.Property(x => x.SearchText).ValueGeneratedOnAddOrUpdate().Metadata
            .SetAfterSaveBehavior(Microsoft.EntityFrameworkCore.Metadata.PropertySaveBehavior.Ignore);
        builder.HasIndex(x => x.Slug).IsUnique().HasDatabaseName("catalog_products_slug_key");
        builder.HasIndex(x => new { x.PublishedAt, x.Id }).IsDescending(true, true)
            .HasDatabaseName("catalog_products_public_listing").HasFilter("(status = 'published'::text)");
        builder.HasIndex(x => new { x.UpdatedAt, x.Id }).IsDescending(true, true).HasDatabaseName("catalog_products_staff_listing");
    }
}

internal sealed class ProductImageConfiguration : IEntityTypeConfiguration<ProductImageRow>
{
    public void Configure(EntityTypeBuilder<ProductImageRow> builder)
    {
        builder.ToTable("catalog_product_images");
        builder.HasKey(x => x.Id);
        builder.Property(x => x.Id).ValueGeneratedNever();
        builder.Property(x => x.Position).HasColumnName("position");
        builder.Property(x => x.DisplayKey).UseCollation("C");
        builder.Property(x => x.ThumbnailKey).UseCollation("C");
        builder.Property(x => x.HasWebp).HasDefaultValue(false);
        builder.HasAlternateKey(x => x.DisplayKey).HasName("catalog_product_images_display_key_key");
        builder.HasAlternateKey(x => x.ThumbnailKey).HasName("catalog_product_images_thumbnail_key_key");
        builder.HasOne<ProductRow>().WithMany().HasForeignKey(x => x.ProductId)
            .HasConstraintName("catalog_product_images_product_id_fkey").OnDelete(DeleteBehavior.NoAction);
    }
}

internal sealed class MediaUploadConfiguration : IEntityTypeConfiguration<MediaUploadRow>
{
    public void Configure(EntityTypeBuilder<MediaUploadRow> builder)
    {
        builder.ToTable("catalog_media_uploads");
        builder.HasKey(x => x.ImageId);
        builder.Property(x => x.ImageId).ValueGeneratedNever();
        builder.Property(x => x.CreatedAt).HasDefaultValueSql("clock_timestamp()");
        builder.HasIndex(x => x.CreatedAt).HasDatabaseName("catalog_media_uploads_created_idx");
    }
}

internal sealed class SiteSettingsConfiguration : IEntityTypeConfiguration<SiteSettingsRow>
{
    public void Configure(EntityTypeBuilder<SiteSettingsRow> builder)
    {
        builder.ToTable("catalog_site_settings", t => t.HasCheckConstraint(
            "catalog_site_settings_business_schedule_check",
            "business_schedule IS NULL OR jsonb_array_length(business_schedule -> 'days') IS NOT DISTINCT FROM 7"));
        builder.HasKey(x => x.Id);
        builder.Property(x => x.Id).ValueGeneratedNever();
        builder.Property(x => x.Version).IsConcurrencyToken();
        builder.Property(x => x.ZaloPhone).HasDefaultValue(string.Empty);
        builder.Property(x => x.BusinessSchedule).HasColumnType("jsonb");
    }
}

internal sealed class LeadConfiguration : IEntityTypeConfiguration<LeadRow>
{
    public void Configure(EntityTypeBuilder<LeadRow> builder)
    {
        builder.ToTable("catalog_leads", t =>
        {
            t.HasCheckConstraint("catalog_leads_name_check", "char_length(name) BETWEEN 1 AND 100");
            t.HasCheckConstraint("catalog_leads_phone_check", "phone ~ '^[0-9]{8,15}$'");
            t.HasCheckConstraint("catalog_leads_note_check", "char_length(note) <= 1000");
            t.HasCheckConstraint("catalog_leads_source_check", "source IN ('contact_page', 'home_page')");
            t.HasCheckConstraint("catalog_leads_zalo_status_check", "zalo_status IN ('unchecked', 'found', 'not_found')");
            t.HasCheckConstraint(
                "catalog_leads_zalo_checked_check",
                "(zalo_status = 'unchecked') = (zalo_checked_at IS NULL) AND (zalo_checked_at IS NULL) = (zalo_checked_by IS NULL)");
            t.HasCheckConstraint("catalog_leads_contacted_check", "(contacted_at IS NULL) = (contacted_by IS NULL)");
            t.HasCheckConstraint("catalog_leads_expiry_check", "expires_at > consented_at");
            t.HasCheckConstraint("catalog_leads_version_check", "version >= 1");
        });
        builder.HasKey(x => x.Id);
        builder.Property(x => x.Id).ValueGeneratedNever();
        builder.Property(x => x.Phone).UseCollation("C");
        builder.Property(x => x.ConsentVersion).UseCollation("C");
        builder.Property(x => x.Version).IsConcurrencyToken();
        builder.HasIndex(x => new { x.CreatedAt, x.Id }).IsDescending(true, true).HasDatabaseName("catalog_leads_listing");
        builder.HasIndex(x => new { x.Phone, x.CreatedAt }).HasDatabaseName("catalog_leads_phone_recent");
        builder.HasIndex(x => new { x.ExpiresAt, x.Id }).HasDatabaseName("catalog_leads_expiry");
        builder.HasOne<LeadConsentRow>().WithMany().HasForeignKey(x => x.ConsentVersion)
            .HasConstraintName("catalog_leads_consent_version_fkey").OnDelete(DeleteBehavior.Restrict);
    }
}

internal sealed class LeadConsentConfiguration : IEntityTypeConfiguration<LeadConsentRow>
{
    public void Configure(EntityTypeBuilder<LeadConsentRow> builder)
    {
        builder.ToTable("catalog_lead_consents", t =>
        {
            t.HasCheckConstraint("catalog_lead_consents_version_check", "version ~ '^[0-9a-z-]{1,40}$'");
            t.HasCheckConstraint("catalog_lead_consents_text_check", "char_length(text) BETWEEN 1 AND 1000");
        });
        builder.HasKey(x => x.Version);
        builder.Property(x => x.Version).UseCollation("C");
        builder.HasIndex(x => x.EffectiveFrom).IsUnique().HasDatabaseName("catalog_lead_consents_effective_from_key");
    }
}
