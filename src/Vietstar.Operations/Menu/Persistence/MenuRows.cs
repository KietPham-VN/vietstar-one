using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata.Builders;
using Vietstar.Operations.Branches.Persistence;

namespace Vietstar.Operations.Menu.Persistence;

internal static class MenuStatus
{
    public const string Active = "active";
    public const string Inactive = "inactive";
}

internal sealed class CategoryRow
{
    public Guid Id { get; set; }
    public string Name { get; set; } = string.Empty;
    public int Position { get; set; }
    public string Status { get; set; } = MenuStatus.Active;
    public long Version { get; set; }
    public DateTimeOffset CreatedAt { get; set; }
    public DateTimeOffset UpdatedAt { get; set; }
}

internal sealed class ItemRow
{
    public Guid Id { get; set; }
    public Guid CategoryId { get; set; }
    public string Name { get; set; } = string.Empty;
    public string Status { get; set; } = MenuStatus.Active;
    public long Version { get; set; }
    public DateTimeOffset CreatedAt { get; set; }
    public DateTimeOffset UpdatedAt { get; set; }
}

/// <summary>A size of an item with its default price in whole VND (BR-POS-014). An item without sizes has one, named "".</summary>
internal sealed class VariantRow
{
    public Guid Id { get; set; }
    public Guid ItemId { get; set; }
    public string Name { get; set; } = string.Empty;
    public long DefaultPrice { get; set; }
    public int Position { get; set; }
    public string Status { get; set; } = MenuStatus.Active;
}

/// <summary>An item listed at a branch (BR-POS-016).</summary>
internal sealed class BranchItemRow
{
    public Guid BranchId { get; set; }
    public Guid ItemId { get; set; }
    public DateTimeOffset ListedAt { get; set; }
    public Guid ListedBy { get; set; }
}

internal sealed class CategoryConfiguration : IEntityTypeConfiguration<CategoryRow>
{
    public const string NameKey = "operations_menu_categories_name_key";

    public void Configure(EntityTypeBuilder<CategoryRow> builder)
    {
        builder.ToTable("operations_menu_categories", t =>
        {
            t.HasCheckConstraint("operations_menu_categories_name_check", "char_length(name) BETWEEN 1 AND 60");
            t.HasCheckConstraint("operations_menu_categories_status_check", "status IN ('active', 'inactive')");
        });
        builder.HasKey(x => x.Id);
        builder.Property(x => x.Id).ValueGeneratedNever();
        builder.Property(x => x.Version).IsConcurrencyToken();
        builder.HasIndex(x => x.Name).IsUnique().HasDatabaseName(NameKey);
    }
}

internal sealed class ItemConfiguration : IEntityTypeConfiguration<ItemRow>
{
    public const string NameKey = "operations_menu_items_name_key";

    public void Configure(EntityTypeBuilder<ItemRow> builder)
    {
        builder.ToTable("operations_menu_items", t =>
        {
            t.HasCheckConstraint("operations_menu_items_name_check", "char_length(name) BETWEEN 1 AND 80");
            t.HasCheckConstraint("operations_menu_items_status_check", "status IN ('active', 'inactive')");
        });
        builder.HasKey(x => x.Id);
        builder.Property(x => x.Id).ValueGeneratedNever();
        builder.Property(x => x.Version).IsConcurrencyToken();
        builder.HasIndex(x => x.Name).IsUnique().HasDatabaseName(NameKey);
        builder.HasOne<CategoryRow>().WithMany().HasForeignKey(x => x.CategoryId)
            .HasConstraintName("operations_menu_items_category_id_fkey").OnDelete(DeleteBehavior.Restrict);
    }
}

internal sealed class VariantConfiguration : IEntityTypeConfiguration<VariantRow>
{
    public void Configure(EntityTypeBuilder<VariantRow> builder)
    {
        builder.ToTable("operations_menu_variants", t =>
        {
            t.HasCheckConstraint("operations_menu_variants_name_check", "char_length(name) <= 30");
            t.HasCheckConstraint("operations_menu_variants_price_check", "default_price BETWEEN 0 AND 100000000");
            t.HasCheckConstraint("operations_menu_variants_status_check", "status IN ('active', 'inactive')");
        });
        builder.HasKey(x => x.Id);
        builder.Property(x => x.Id).ValueGeneratedNever();
        builder.HasIndex(x => new { x.ItemId, x.Name }).IsUnique().HasDatabaseName("operations_menu_variants_item_name_key");
        builder.HasOne<ItemRow>().WithMany().HasForeignKey(x => x.ItemId)
            .HasConstraintName("operations_menu_variants_item_id_fkey").OnDelete(DeleteBehavior.Restrict);
    }
}

internal sealed class BranchItemConfiguration : IEntityTypeConfiguration<BranchItemRow>
{
    public void Configure(EntityTypeBuilder<BranchItemRow> builder)
    {
        builder.ToTable("operations_branch_menu_items");
        builder.HasKey(x => new { x.BranchId, x.ItemId });
        builder.HasOne<BranchRow>().WithMany().HasForeignKey(x => x.BranchId)
            .HasConstraintName("operations_branch_menu_items_branch_id_fkey").OnDelete(DeleteBehavior.Restrict);
        builder.HasOne<ItemRow>().WithMany().HasForeignKey(x => x.ItemId)
            .HasConstraintName("operations_branch_menu_items_item_id_fkey").OnDelete(DeleteBehavior.Restrict);
    }
}
