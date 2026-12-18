namespace Vietstar.Operations.Branches;

/// <summary>A branch as staff see it.</summary>
public sealed record BranchView(Guid Id, string Code, string Name, string Address, string TimeZone, bool Active, long Version);
