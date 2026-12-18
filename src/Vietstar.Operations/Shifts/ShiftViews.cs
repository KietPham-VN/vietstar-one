namespace Vietstar.Operations.Shifts;

/// <summary>
/// An open shift and its drawer, in whole VND. Expected cash is the opening cash plus the cash sales (BR-POS-134); the
/// counted cash, differences and closing arrive with 06.2.
/// </summary>
public sealed record ShiftView(
    Guid Id,
    Guid BranchId,
    DateOnly BusinessDate,
    DateTimeOffset OpenedAt,
    Guid OpenedBy,
    long OpeningCash,
    long CashSales,
    long ExpectedCash,
    IReadOnlyList<Guid> Participants,
    long Version)
{
    public bool Equals(ShiftView? other) =>
        other is not null && Id == other.Id && BranchId == other.BranchId && BusinessDate == other.BusinessDate
        && OpenedAt == other.OpenedAt && OpenedBy == other.OpenedBy && OpeningCash == other.OpeningCash
        && CashSales == other.CashSales && ExpectedCash == other.ExpectedCash && Version == other.Version
        && Participants.SequenceEqual(other.Participants);

    public override int GetHashCode() => HashCode.Combine(Id, Version, ExpectedCash);
}

/// <summary>The branch's open shift, or none.</summary>
public sealed record CurrentShift(ShiftView? Shift);
