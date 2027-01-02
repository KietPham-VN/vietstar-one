using Vietstar.SharedKernel;

namespace Vietstar.Operations.Inventory;

/// <summary>Whether an ingredient is bought (raw) or made at a branch from others (semi-finished, BR-POS-028).</summary>
public enum IngredientKind
{
    Raw,
    SemiFinished,
}

public static class IngredientKinds
{
    public static string Code(this IngredientKind kind) => kind switch
    {
        IngredientKind.Raw => "raw",
        IngredientKind.SemiFinished => "semi_finished",
        _ => throw new ArgumentOutOfRangeException(nameof(kind)),
    };

    public static IngredientKind Parse(string code) => code switch
    {
        "raw" => IngredientKind.Raw,
        "semi_finished" => IngredientKind.SemiFinished,
        _ => throw new VietstarException(ErrorCode.Internal, "unknown ingredient kind"),
    };
}

/// <summary>An ingredient with its pack units (active and inactive), in the order they were added.</summary>
public sealed record IngredientView(
    Guid Id, string Name, BaseUnit BaseUnit, bool Active, long Version, IngredientKind Kind, IReadOnlyList<PackUnitView> PackUnits)
{
    public bool Equals(IngredientView? other) =>
        other is not null && Id == other.Id && Name == other.Name && BaseUnit == other.BaseUnit && Active == other.Active
        && Version == other.Version && Kind == other.Kind && PackUnits.SequenceEqual(other.PackUnits);

    public override int GetHashCode() => HashCode.Combine(Id, Version);
}

/// <summary>A pack unit: how many thousandths of the base unit one pack holds.</summary>
public sealed record PackUnitView(Guid Id, string Name, long FactorMilli, bool Active);

/// <summary>A pack unit to keep (with its id) or add (without one); every existing pack unit is sent.</summary>
public sealed record PackUnitChange(Guid? Id, string Name, long FactorMilli, bool Active = true);

/// <summary>
/// One stock movement. Quantities are thousandths of the base unit and unit costs millionths of a VND (ADR 0013). A
/// receipt keeps what was entered: a standard unit, or a pack unit with the factor in force, and then the entered
/// quantity counts packs. A sale consumption names the order (source) and line, and the recipe used.
/// </summary>
public sealed record StockMovementView(
    Guid Id,
    Guid BranchId,
    Guid IngredientId,
    string Type,
    long QuantityMilli,
    long BalanceAfterMilli,
    long? EnteredQuantityMilli,
    EnteredUnit? EnteredUnit,
    long? UnitCostMicro,
    string SourceType,
    Guid SourceId,
    Guid? SourceLineId,
    Guid? RecipeId,
    DateTimeOffset OccurredAt,
    DateTimeOffset RecordedAt,
    Guid ActorId,
    string? Reference,
    string? Note,
    Guid? PackUnitId = null,
    long? PackFactorMilli = null);

public sealed record StockMovementPage(IReadOnlyList<StockMovementView> Movements, Guid? Next);

/// <summary>A branch's balance of one ingredient; negative balances are shown as they are (BR-POS-046).</summary>
public sealed record StockBalanceView(Guid IngredientId, string IngredientName, BaseUnit BaseUnit, long QuantityMilli, bool Negative);

/// <summary>The movement types of 06.1 (BR-POS-043); the others arrive with their increments.</summary>
public static class StockMovementTypes
{
    public const string Receipt = "receipt";
    public const string SaleConsumption = "sale_consumption";
    public const string BatchConsumption = "batch_consumption";
    public const string BatchProduction = "batch_production";
}
