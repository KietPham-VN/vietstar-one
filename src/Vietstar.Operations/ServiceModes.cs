using Vietstar.SharedKernel;

namespace Vietstar.Operations;

/// <summary>
/// The service modes a recipe line applies to (PBD-10, BR-POS-034): any non-empty set of dine-in, takeaway and
/// delivery. Stored as the bit set (1, 2, 4); <see cref="All"/> is the full set.
/// </summary>
[Flags]
public enum ServiceModes
{
    None = 0,
    DineIn = 1,
    Takeaway = 2,
    Delivery = 4,
    All = DineIn | Takeaway | Delivery,
}

public static class ServiceModeSets
{
    /// <summary>Whether the set names at least one mode and nothing else.</summary>
    public static bool IsValid(this ServiceModes modes) => modes is > ServiceModes.None and <= ServiceModes.All;

    /// <summary>The mode of an order, from its stored code.</summary>
    public static ServiceModes OfOrder(string code) => code switch
    {
        "dine_in" => ServiceModes.DineIn,
        "takeaway" => ServiceModes.Takeaway,
        "delivery" => ServiceModes.Delivery,
        _ => throw new VietstarException(ErrorCode.Internal, "unknown service mode"),
    };
}
