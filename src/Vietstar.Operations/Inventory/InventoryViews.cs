namespace Vietstar.Operations.Inventory;

public sealed record IngredientView(Guid Id, string Name, BaseUnit BaseUnit, bool Active, long Version);

/// <summary>
/// One stock movement. Quantities are thousandths of the base unit and unit costs millionths of a VND (ADR 0013). A
/// receipt keeps what was entered; a sale consumption names the order (source) and line, and the recipe used.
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
    string? Note);

public sealed record StockMovementPage(IReadOnlyList<StockMovementView> Movements, Guid? Next);

/// <summary>A branch's balance of one ingredient; negative balances are shown as they are (BR-POS-046).</summary>
public sealed record StockBalanceView(Guid IngredientId, string IngredientName, BaseUnit BaseUnit, long QuantityMilli, bool Negative);

/// <summary>The movement types of 06.1 (BR-POS-043); the others arrive with their increments.</summary>
public static class StockMovementTypes
{
    public const string Receipt = "receipt";
    public const string SaleConsumption = "sale_consumption";
}
