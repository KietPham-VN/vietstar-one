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

/// <summary>An item listed at a branch (BR-POS-016), possibly marked temporarily sold out there.</summary>
internal sealed class BranchItemRow
{
    public Guid BranchId { get; set; }
    public Guid ItemId { get; set; }
    public DateTimeOffset ListedAt { get; set; }
    public Guid ListedBy { get; set; }
    public bool SoldOut { get; set; }
}

/// <summary>A group of modifiers (toppings, ice level) with how many of them a line may carry (BR-POS-019).</summary>
internal sealed class ModifierGroupRow
{
    public Guid Id { get; set; }
    public string Name { get; set; } = string.Empty;
    public int MinSelected { get; set; }
    public int MaxSelected { get; set; }
    public string Status { get; set; } = MenuStatus.Active;
    public long Version { get; set; }
    public DateTimeOffset CreatedAt { get; set; }
    public DateTimeOffset UpdatedAt { get; set; }
}

/// <summary>A modifier with its price in whole VND (BR-POS-019); deactivated, never deleted (BR-POS-020).</summary>
internal sealed class ModifierRow
{
    public Guid Id { get; set; }
    public Guid GroupId { get; set; }
    public string Name { get; set; } = string.Empty;
    public long Price { get; set; }
    public int Position { get; set; }
    public string Status { get; set; } = MenuStatus.Active;
}

/// <summary>A modifier group an item offers, in order.</summary>
internal sealed class ItemModifierGroupRow
{
    public Guid ItemId { get; set; }
    public Guid GroupId { get; set; }
    public int Position { get; set; }
}

/// <summary>A branch's own price of a variant (PBD-01, BR-POS-011); its absence means the default applies.</summary>
internal sealed class BranchVariantPriceRow
{
    public Guid BranchId { get; set; }
    public Guid VariantId { get; set; }
    public long Price { get; set; }
    public DateTimeOffset UpdatedAt { get; set; }
    public Guid UpdatedBy { get; set; }
}

/// <summary>A modifier marked temporarily sold out at a branch (BR-POS-019).</summary>
internal sealed class BranchModifierRow
{
    public Guid BranchId { get; set; }
    public Guid ModifierId { get; set; }
    public DateTimeOffset MarkedAt { get; set; }
    public Guid MarkedBy { get; set; }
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
    public const string NameKey = "operations_menu_variants_item_name_key";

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
        builder.HasIndex(x => new { x.ItemId, x.Name }).IsUnique().HasDatabaseName(NameKey);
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
        builder.Property(x => x.SoldOut).HasDefaultValueSql("false");
        builder.HasOne<BranchRow>().WithMany().HasForeignKey(x => x.BranchId)
            .HasConstraintName("operations_branch_menu_items_branch_id_fkey").OnDelete(DeleteBehavior.Restrict);
        builder.HasOne<ItemRow>().WithMany().HasForeignKey(x => x.ItemId)
            .HasConstraintName("operations_branch_menu_items_item_id_fkey").OnDelete(DeleteBehavior.Restrict);
    }
}

internal sealed class ModifierGroupConfiguration : IEntityTypeConfiguration<ModifierGroupRow>
{
    public const string NameKey = "operations_modifier_groups_name_key";

    public void Configure(EntityTypeBuilder<ModifierGroupRow> builder)
    {
        builder.ToTable("operations_modifier_groups", t =>
        {
            t.HasCheckConstraint("operations_modifier_groups_name_check", "char_length(name) BETWEEN 1 AND 60");
            t.HasCheckConstraint("operations_modifier_groups_selection_check", "min_selected >= 0 AND max_selected BETWEEN 1 AND 10 AND min_selected <= max_selected");
            t.HasCheckConstraint("operations_modifier_groups_status_check", "status IN ('active', 'inactive')");
        });
        builder.HasKey(x => x.Id);
        builder.Property(x => x.Id).ValueGeneratedNever();
        builder.Property(x => x.Version).IsConcurrencyToken();
        builder.HasIndex(x => x.Name).IsUnique().HasDatabaseName(NameKey);
    }
}

internal sealed class ModifierConfiguration : IEntityTypeConfiguration<ModifierRow>
{
    public const string NameKey = "operations_modifiers_group_name_key";

    public void Configure(EntityTypeBuilder<ModifierRow> builder)
    {
        builder.ToTable("operations_modifiers", t =>
        {
            t.HasCheckConstraint("operations_modifiers_name_check", "char_length(name) BETWEEN 1 AND 60");
            t.HasCheckConstraint("operations_modifiers_price_check", "price BETWEEN 0 AND 100000000");
            t.HasCheckConstraint("operations_modifiers_status_check", "status IN ('active', 'inactive')");
        });
        builder.HasKey(x => x.Id);
        builder.Property(x => x.Id).ValueGeneratedNever();
        builder.HasIndex(x => new { x.GroupId, x.Name }).IsUnique().HasDatabaseName(NameKey);
        builder.HasOne<ModifierGroupRow>().WithMany().HasForeignKey(x => x.GroupId)
            .HasConstraintName("operations_modifiers_group_id_fkey").OnDelete(DeleteBehavior.Restrict);
    }
}

internal sealed class ItemModifierGroupConfiguration : IEntityTypeConfiguration<ItemModifierGroupRow>
{
    public void Configure(EntityTypeBuilder<ItemModifierGroupRow> builder)
    {
        builder.ToTable("operations_menu_item_modifier_groups");
        builder.HasKey(x => new { x.ItemId, x.GroupId });
        builder.HasOne<ItemRow>().WithMany().HasForeignKey(x => x.ItemId)
            .HasConstraintName("operations_menu_item_modifier_groups_item_id_fkey").OnDelete(DeleteBehavior.Restrict);
        builder.HasOne<ModifierGroupRow>().WithMany().HasForeignKey(x => x.GroupId)
            .HasConstraintName("operations_menu_item_modifier_groups_group_id_fkey").OnDelete(DeleteBehavior.Restrict);
    }
}

internal sealed class BranchVariantPriceConfiguration : IEntityTypeConfiguration<BranchVariantPriceRow>
{
    public void Configure(EntityTypeBuilder<BranchVariantPriceRow> builder)
    {
        builder.ToTable("operations_branch_variant_prices", t =>
            t.HasCheckConstraint("operations_branch_variant_prices_price_check", "price BETWEEN 0 AND 100000000"));
        builder.HasKey(x => new { x.BranchId, x.VariantId });
        builder.HasOne<BranchRow>().WithMany().HasForeignKey(x => x.BranchId)
            .HasConstraintName("operations_branch_variant_prices_branch_id_fkey").OnDelete(DeleteBehavior.Restrict);
        builder.HasOne<VariantRow>().WithMany().HasForeignKey(x => x.VariantId)
            .HasConstraintName("operations_branch_variant_prices_variant_id_fkey").OnDelete(DeleteBehavior.Restrict);
    }
}

internal sealed class BranchModifierConfiguration : IEntityTypeConfiguration<BranchModifierRow>
{
    public void Configure(EntityTypeBuilder<BranchModifierRow> builder)
    {
        builder.ToTable("operations_branch_sold_out_modifiers");
        builder.HasKey(x => new { x.BranchId, x.ModifierId });
        builder.HasOne<BranchRow>().WithMany().HasForeignKey(x => x.BranchId)
            .HasConstraintName("operations_branch_sold_out_modifiers_branch_id_fkey").OnDelete(DeleteBehavior.Restrict);
        builder.HasOne<ModifierRow>().WithMany().HasForeignKey(x => x.ModifierId)
            .HasConstraintName("operations_branch_sold_out_modifiers_modifier_id_fkey").OnDelete(DeleteBehavior.Restrict);
    }
}
