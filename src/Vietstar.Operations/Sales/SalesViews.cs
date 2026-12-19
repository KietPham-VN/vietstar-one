namespace Vietstar.Operations.Sales;

/// <summary>
/// An order and its lines, amounts in whole VND. The fulfillment status is derived from the lines: created until a line
/// starts, served when every line is served, prepared when every line is prepared or served, preparing otherwise.
/// </summary>
public sealed record OrderView(
    Guid Id,
    Guid BranchId,
    long Number,
    DateOnly BusinessDate,
    int Ticket,
    string ServiceMode,
    string? Label,
    string PaymentStatus,
    string FulfillmentStatus,
    long Total,
    Guid ShiftId,
    Guid CreatedBy,
    DateTimeOffset CreatedAt,
    long Version,
    IReadOnlyList<OrderLineView> Lines)
{
    public bool Equals(OrderView? other) =>
        other is not null && Id == other.Id && BranchId == other.BranchId && Number == other.Number
        && BusinessDate == other.BusinessDate && Ticket == other.Ticket && ServiceMode == other.ServiceMode
        && Label == other.Label && PaymentStatus == other.PaymentStatus && FulfillmentStatus == other.FulfillmentStatus
        && Total == other.Total && ShiftId == other.ShiftId && CreatedBy == other.CreatedBy && CreatedAt == other.CreatedAt
        && Version == other.Version && Lines.SequenceEqual(other.Lines);

    public override int GetHashCode() => HashCode.Combine(Id, Version);
}

/// <summary>A line with the names, modifiers and price stored when it was added (BR-POS-017) and its preparation state.</summary>
public sealed record OrderLineView(
    Guid Id,
    int LineNo,
    Guid VariantId,
    string ItemName,
    string VariantName,
    long UnitPrice,
    int Quantity,
    long Amount,
    string? Note,
    string Status,
    Guid? RecipeId,
    DateTimeOffset? PreparationStartedAt,
    Guid? PreparationStartedBy,
    DateTimeOffset? PreparedAt,
    Guid? PreparedBy,
    DateTimeOffset? ServedAt,
    Guid? ServedBy,
    long Version,
    IReadOnlyList<OrderLineModifierView> Modifiers)
{
    /// <summary>Empty, not null, in a receipt stored before increment 06.3, whose lines have no modifiers.</summary>
    public IReadOnlyList<OrderLineModifierView> Modifiers { get; init; } = Modifiers ?? [];

    public bool Equals(OrderLineView? other) =>
        other is not null && Id == other.Id && LineNo == other.LineNo && VariantId == other.VariantId && ItemName == other.ItemName
        && VariantName == other.VariantName && UnitPrice == other.UnitPrice && Quantity == other.Quantity && Amount == other.Amount
        && Note == other.Note && Status == other.Status && RecipeId == other.RecipeId && PreparationStartedAt == other.PreparationStartedAt
        && PreparationStartedBy == other.PreparationStartedBy && PreparedAt == other.PreparedAt && PreparedBy == other.PreparedBy
        && ServedAt == other.ServedAt && ServedBy == other.ServedBy && Version == other.Version && Modifiers.SequenceEqual(other.Modifiers);

    public override int GetHashCode() => HashCode.Combine(Id, Version);
}

/// <summary>A modifier of a line with the name and price stored when the line was added; the unit price includes it.</summary>
public sealed record OrderLineModifierView(Guid ModifierId, string Name, long Price);
