namespace Vietstar.Operations.Branches;

/// <summary>A branch as staff see it.</summary>
public sealed record BranchView(Guid Id, string Code, string Name, string Address, string TimeZone, bool Active, long Version);

/// <summary>A table of a branch (US-POS-038): its code is unique within the branch.</summary>
public sealed record TableView(Guid Id, Guid BranchId, string Code, bool Active, long Version);
