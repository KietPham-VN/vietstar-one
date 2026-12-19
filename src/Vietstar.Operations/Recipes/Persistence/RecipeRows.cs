using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata.Builders;
using Vietstar.Operations.Branches.Persistence;
using Vietstar.Operations.Inventory.Persistence;
using Vietstar.Operations.Menu.Persistence;

namespace Vietstar.Operations.Recipes.Persistence;

/// <summary>
/// A published, immutable version of a recipe (BR-POS-031, 032). Its subject is a variant or a modifier and its scope
/// the company (no branch) or one branch; each subject and scope numbers its own versions and the highest is current.
/// A branch withdraws its recipe by marking its current version; the company recipe then applies (plan 06.3, point 6).
/// </summary>
internal sealed class RecipeRow
{
    public Guid Id { get; set; }
    public Guid? VariantId { get; set; }
    public Guid? ModifierId { get; set; }
    public Guid? BranchId { get; set; }
    public int Version { get; set; }
    public DateTimeOffset PublishedAt { get; set; }
    public Guid PublishedBy { get; set; }
    public DateTimeOffset? WithdrawnAt { get; set; }
    public Guid? WithdrawnBy { get; set; }
}

internal sealed class RecipeLineRow
{
    public Guid RecipeId { get; set; }
    public int LineNo { get; set; }
    public Guid IngredientId { get; set; }
    public decimal Quantity { get; set; }

    /// <summary>The <see cref="ServiceModes"/> the line applies to.</summary>
    public short ServiceModes { get; set; } = (short)Operations.ServiceModes.All;
}

internal sealed class RecipeConfiguration : IEntityTypeConfiguration<RecipeRow>
{
    public const string VersionKey = "operations_recipes_subject_version_key";

    public void Configure(EntityTypeBuilder<RecipeRow> builder)
    {
        builder.ToTable("operations_recipes", t =>
        {
            t.HasCheckConstraint("operations_recipes_version_check", "version >= 1");
            t.HasCheckConstraint("operations_recipes_subject_check", "(variant_id IS NULL) <> (modifier_id IS NULL)");
            t.HasCheckConstraint("operations_recipes_withdrawn_check",
                "(withdrawn_at IS NULL AND withdrawn_by IS NULL) OR (withdrawn_at IS NOT NULL AND withdrawn_by IS NOT NULL AND branch_id IS NOT NULL)");
        });
        builder.HasKey(x => x.Id);
        builder.Property(x => x.Id).ValueGeneratedNever();
        builder.HasIndex(x => new { x.VariantId, x.ModifierId, x.BranchId, x.Version }).IsUnique().AreNullsDistinct(false)
            .HasDatabaseName(VersionKey);
        builder.HasIndex(x => x.ModifierId).HasDatabaseName("operations_recipes_modifier_id_idx");
        builder.HasIndex(x => x.BranchId).HasDatabaseName("operations_recipes_branch_id_idx");
        builder.HasOne<VariantRow>().WithMany().HasForeignKey(x => x.VariantId)
            .HasConstraintName("operations_recipes_variant_id_fkey").OnDelete(DeleteBehavior.Restrict);
        builder.HasOne<ModifierRow>().WithMany().HasForeignKey(x => x.ModifierId)
            .HasConstraintName("operations_recipes_modifier_id_fkey").OnDelete(DeleteBehavior.Restrict);
        builder.HasOne<BranchRow>().WithMany().HasForeignKey(x => x.BranchId)
            .HasConstraintName("operations_recipes_branch_id_fkey").OnDelete(DeleteBehavior.Restrict);
    }
}

internal sealed class RecipeLineConfiguration : IEntityTypeConfiguration<RecipeLineRow>
{
    public void Configure(EntityTypeBuilder<RecipeLineRow> builder)
    {
        builder.ToTable("operations_recipe_lines", t =>
        {
            t.HasCheckConstraint("operations_recipe_lines_quantity_check", "quantity > 0 AND quantity <= 1000000");
            t.HasCheckConstraint("operations_recipe_lines_service_modes_check", "service_modes BETWEEN 1 AND 7");
        });
        builder.HasKey(x => new { x.RecipeId, x.LineNo });
        builder.Property(x => x.Quantity).HasPrecision(18, 3);
        builder.Property(x => x.ServiceModes).HasDefaultValue((short)Operations.ServiceModes.All);
        // An ingredient may appear twice with disjoint service modes (AC-US-POS-013-06), checked on publishing.
        builder.HasIndex(x => x.IngredientId).HasDatabaseName("operations_recipe_lines_ingredient_id_idx");
        builder.HasOne<RecipeRow>().WithMany().HasForeignKey(x => x.RecipeId)
            .HasConstraintName("operations_recipe_lines_recipe_id_fkey").OnDelete(DeleteBehavior.Restrict);
        builder.HasOne<IngredientRow>().WithMany().HasForeignKey(x => x.IngredientId)
            .HasConstraintName("operations_recipe_lines_ingredient_id_fkey").OnDelete(DeleteBehavior.Restrict);
    }
}
