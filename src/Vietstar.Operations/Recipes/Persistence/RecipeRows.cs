using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata.Builders;
using Vietstar.Operations.Inventory.Persistence;
using Vietstar.Operations.Menu.Persistence;

namespace Vietstar.Operations.Recipes.Persistence;

/// <summary>
/// A published, immutable version of a variant's company recipe (BR-POS-031, 032). The highest version is current.
/// Service-mode lines, modifier and branch recipes arrive in 06.3.
/// </summary>
internal sealed class RecipeRow
{
    public Guid Id { get; set; }
    public Guid VariantId { get; set; }
    public int Version { get; set; }
    public DateTimeOffset PublishedAt { get; set; }
    public Guid PublishedBy { get; set; }
}

internal sealed class RecipeLineRow
{
    public Guid RecipeId { get; set; }
    public int LineNo { get; set; }
    public Guid IngredientId { get; set; }
    public decimal Quantity { get; set; }
}

internal sealed class RecipeConfiguration : IEntityTypeConfiguration<RecipeRow>
{
    public const string VersionKey = "operations_recipes_variant_version_key";

    public void Configure(EntityTypeBuilder<RecipeRow> builder)
    {
        builder.ToTable("operations_recipes", t => t.HasCheckConstraint("operations_recipes_version_check", "version >= 1"));
        builder.HasKey(x => x.Id);
        builder.Property(x => x.Id).ValueGeneratedNever();
        builder.HasIndex(x => new { x.VariantId, x.Version }).IsUnique().HasDatabaseName(VersionKey);
        builder.HasOne<VariantRow>().WithMany().HasForeignKey(x => x.VariantId)
            .HasConstraintName("operations_recipes_variant_id_fkey").OnDelete(DeleteBehavior.Restrict);
    }
}

internal sealed class RecipeLineConfiguration : IEntityTypeConfiguration<RecipeLineRow>
{
    public void Configure(EntityTypeBuilder<RecipeLineRow> builder)
    {
        builder.ToTable("operations_recipe_lines", t =>
            t.HasCheckConstraint("operations_recipe_lines_quantity_check", "quantity > 0 AND quantity <= 1000000"));
        builder.HasKey(x => new { x.RecipeId, x.LineNo });
        builder.Property(x => x.Quantity).HasPrecision(18, 3);
        builder.HasIndex(x => new { x.RecipeId, x.IngredientId }).IsUnique().HasDatabaseName("operations_recipe_lines_ingredient_key");
        builder.HasOne<RecipeRow>().WithMany().HasForeignKey(x => x.RecipeId)
            .HasConstraintName("operations_recipe_lines_recipe_id_fkey").OnDelete(DeleteBehavior.Restrict);
        builder.HasOne<IngredientRow>().WithMany().HasForeignKey(x => x.IngredientId)
            .HasConstraintName("operations_recipe_lines_ingredient_id_fkey").OnDelete(DeleteBehavior.Restrict);
    }
}
