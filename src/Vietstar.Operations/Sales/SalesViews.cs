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

/// <summary>A line with the names and price stored when it was added (BR-POS-017) and its preparation state.</summary>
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
    long Version);
