using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata.Builders;
using Vietstar.Operations.Branches.Persistence;
using Vietstar.Operations.Persistence;

namespace Vietstar.Operations.Inventory.Persistence;

/// <summary>A company ingredient counted in one base unit (BR-POS-023, 024), raw or semi-finished (BR-POS-028).</summary>
internal sealed class IngredientRow
{
    public Guid Id { get; set; }
    public string Name { get; set; } = string.Empty;
    public string BaseUnit { get; set; } = string.Empty;
    public string Kind { get; set; } = "raw";
    public string Status { get; set; } = "active";
    public long Version { get; set; }
    public DateTimeOffset CreatedAt { get; set; }
    public DateTimeOffset UpdatedAt { get; set; }
}

/// <summary>
/// One immutable stock change at a branch (BR-POS-041 to 044). The signed quantity is in the base unit; a receipt also
/// keeps what was entered and its unit cost. No cost is derived in 06.1: consumption carries no cost (ADR 0016 later).
/// </summary>
internal sealed class StockMovementRow
{
    public Guid Id { get; set; }
    public Guid BranchId { get; set; }
    public Guid IngredientId { get; set; }
    public string MovementType { get; set; } = string.Empty;
    public decimal Quantity { get; set; }
    public decimal BalanceAfter { get; set; }
    public decimal? EnteredQuantity { get; set; }
    public string? EnteredUnit { get; set; }
    public decimal? UnitCost { get; set; }
    public string SourceType { get; set; } = string.Empty;
    public Guid SourceId { get; set; }
    public Guid? SourceLineId { get; set; }
    public Guid? RecipeId { get; set; }
    public Guid? PackUnitId { get; set; }
    public decimal? PackFactor { get; set; }
    public DateTimeOffset OccurredAt { get; set; }
    public DateTimeOffset RecordedAt { get; set; }
    public Guid ActorId { get; set; }
    public string? Reference { get; set; }
    public string? Note { get; set; }
}

/// <summary>
/// A named pack of an ingredient, such as a box of 50 straws (BR-POS-025): its factor in base units, three decimals.
/// Removed by deactivation; a receipt keeps the factor it was entered with.
/// </summary>
internal sealed class PackUnitRow
{
    public Guid Id { get; set; }
    public Guid IngredientId { get; set; }
    public string Name { get; set; } = string.Empty;
    public decimal Factor { get; set; }
    public string Status { get; set; } = "active";
    public DateTimeOffset CreatedAt { get; set; }
    public DateTimeOffset UpdatedAt { get; set; }
}

/// <summary>The sum of a branch's movements of one ingredient, changed in the same transaction as each (BR-POS-042).</summary>
internal sealed class StockBalanceRow
{
    public Guid BranchId { get; set; }
    public Guid IngredientId { get; set; }
    public decimal Quantity { get; set; }
    public DateTimeOffset UpdatedAt { get; set; }
}

internal sealed class IngredientConfiguration : IEntityTypeConfiguration<IngredientRow>
{
    public const string NameKey = "operations_ingredients_name_key";

    public void Configure(EntityTypeBuilder<IngredientRow> builder)
    {
        builder.ToTable("operations_ingredients", t =>
        {
            t.HasCheckConstraint("operations_ingredients_name_check", "char_length(name) BETWEEN 1 AND 80");
            t.HasCheckConstraint("operations_ingredients_base_unit_check", "base_unit IN ('g', 'ml', 'piece')");
            t.HasCheckConstraint("operations_ingredients_kind_check", "kind IN ('raw', 'semi_finished')");
            t.HasCheckConstraint("operations_ingredients_status_check", "status IN ('active', 'inactive')");
        });
        RowConventions.KeyedVersionedNamed(builder, NameKey);
    }
}

internal sealed class StockMovementConfiguration : IEntityTypeConfiguration<StockMovementRow>
{
    public void Configure(EntityTypeBuilder<StockMovementRow> builder)
    {
        builder.ToTable("operations_stock_movements", t =>
        {
            t.HasCheckConstraint("operations_stock_movements_type_check", "movement_type IN ('receipt', 'sale_consumption', 'batch_consumption', 'batch_production')");
            t.HasCheckConstraint("operations_stock_movements_batch_check",
                """
                movement_type NOT IN ('batch_consumption', 'batch_production') OR
                (source_type = 'coffee_batch' AND
                 ((movement_type = 'batch_consumption' AND quantity < 0) OR (movement_type = 'batch_production' AND quantity > 0)))
                """);
            t.HasCheckConstraint("operations_stock_movements_quantity_check", "quantity <> 0 AND abs(quantity) <= 1000000000000");
            // A receipt names either a standard unit or a pack unit with its factor in force (BR-POS-025).
            t.HasCheckConstraint("operations_stock_movements_receipt_entry_check",
                "movement_type <> 'receipt' OR (quantity > 0 AND entered_quantity > 0 AND unit_cost >= 0 AND (entered_unit IS NULL) <> (pack_unit_id IS NULL))");
            t.HasCheckConstraint("operations_stock_movements_pack_check",
                "(pack_unit_id IS NULL AND pack_factor IS NULL) OR (pack_unit_id IS NOT NULL AND pack_factor > 0)");
            t.HasCheckConstraint("operations_stock_movements_unit_cost_check", "unit_cost IS NULL OR unit_cost BETWEEN 0 AND 1000000000");
            t.HasCheckConstraint("operations_stock_movements_text_check",
                "(reference IS NULL OR char_length(reference) <= 60) AND (note IS NULL OR char_length(note) <= 200)");
        });
        builder.HasKey(x => x.Id);
        builder.Property(x => x.Id).ValueGeneratedNever();
        builder.Property(x => x.Quantity).HasPrecision(18, 3);
        builder.Property(x => x.BalanceAfter).HasPrecision(18, 3);
        builder.Property(x => x.EnteredQuantity).HasPrecision(18, 3);
        builder.Property(x => x.UnitCost).HasPrecision(18, 6);
        builder.Property(x => x.PackFactor).HasPrecision(18, 3);
        builder.HasIndex(x => new { x.BranchId, x.IngredientId, x.OccurredAt, x.Id }).IsDescending(false, false, true, true)
            .HasDatabaseName("operations_stock_movements_history");
        // One movement per line, ingredient and recipe: a drink and its modifiers may use the same ingredient (06.3).
        builder.HasIndex(x => new { x.SourceLineId, x.IngredientId, x.RecipeId }).IsUnique().HasFilter("(movement_type = 'sale_consumption'::text)")
            .HasDatabaseName("operations_stock_movements_consumption_recipe_key");
        builder.HasOne<BranchRow>().WithMany().HasForeignKey(x => x.BranchId)
            .HasConstraintName("operations_stock_movements_branch_id_fkey").OnDelete(DeleteBehavior.Restrict);
        builder.HasOne<IngredientRow>().WithMany().HasForeignKey(x => x.IngredientId)
            .HasConstraintName("operations_stock_movements_ingredient_id_fkey").OnDelete(DeleteBehavior.Restrict);
        builder.HasOne<PackUnitRow>().WithMany().HasForeignKey(x => x.PackUnitId)
            .HasConstraintName("operations_stock_movements_pack_unit_id_fkey").OnDelete(DeleteBehavior.Restrict);
    }
}

internal sealed class PackUnitConfiguration : IEntityTypeConfiguration<PackUnitRow>
{
    public const string NameKey = "operations_ingredient_pack_units_name_key";

    public void Configure(EntityTypeBuilder<PackUnitRow> builder)
    {
        builder.ToTable("operations_ingredient_pack_units", t =>
        {
            t.HasCheckConstraint("operations_ingredient_pack_units_name_check", "char_length(name) BETWEEN 1 AND 40");
            t.HasCheckConstraint("operations_ingredient_pack_units_factor_check", "factor > 0 AND factor <= 1000000");
            t.HasCheckConstraint("operations_ingredient_pack_units_status_check", "status IN ('active', 'inactive')");
        });
        builder.HasKey(x => x.Id);
        builder.Property(x => x.Id).ValueGeneratedNever();
        builder.Property(x => x.Factor).HasPrecision(18, 3);
        builder.HasIndex(x => new { x.IngredientId, x.Name }).IsUnique().HasDatabaseName(NameKey);
        builder.HasOne<IngredientRow>().WithMany().HasForeignKey(x => x.IngredientId)
            .HasConstraintName("operations_ingredient_pack_units_ingredient_id_fkey").OnDelete(DeleteBehavior.Restrict);
    }
}

internal sealed class StockBalanceConfiguration : IEntityTypeConfiguration<StockBalanceRow>
{
    public void Configure(EntityTypeBuilder<StockBalanceRow> builder)
    {
        builder.ToTable("operations_stock_balances", t =>
            t.HasCheckConstraint("operations_stock_balances_quantity_check", "abs(quantity) <= 1000000000000"));
        builder.HasKey(x => new { x.BranchId, x.IngredientId });
        builder.Property(x => x.Quantity).HasPrecision(18, 3);
        builder.HasOne<BranchRow>().WithMany().HasForeignKey(x => x.BranchId)
            .HasConstraintName("operations_stock_balances_branch_id_fkey").OnDelete(DeleteBehavior.Restrict);
        builder.HasOne<IngredientRow>().WithMany().HasForeignKey(x => x.IngredientId)
            .HasConstraintName("operations_stock_balances_ingredient_id_fkey").OnDelete(DeleteBehavior.Restrict);
    }
}
