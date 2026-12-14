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
        builder.ToTable("catalog_site_settings");
        builder.HasKey(x => x.Id);
        builder.Property(x => x.Id).ValueGeneratedNever();
        builder.Property(x => x.Version).IsConcurrencyToken();
        builder.Property(x => x.ZaloPhone).HasDefaultValue(string.Empty);
    }
}
