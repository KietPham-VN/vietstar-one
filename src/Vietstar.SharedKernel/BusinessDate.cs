namespace Vietstar.SharedKernel;

/// <summary>
/// The calendar date a business event belongs to (PBD-32, ADR 0012). The MVP accepts one branch time zone,
/// <c>Asia/Ho_Chi_Minh</c>, fixed at UTC+07:00 without daylight saving since 1975, so the conversion does not depend on
/// the operating system's time-zone data. The date is stored with the event; reports never recompute it.
/// </summary>
public static class BusinessDate
{
    /// <summary>The only branch time zone accepted in the MVP.</summary>
    public const string TimeZone = "Asia/Ho_Chi_Minh";

    private static readonly TimeSpan Offset = TimeSpan.FromHours(7);

    public static DateOnly Of(DateTimeOffset instant) => DateOnly.FromDateTime(instant.ToOffset(Offset).DateTime);

    /// <summary>The instant a business date begins (midnight at the branch time zone), in UTC.</summary>
    public static DateTimeOffset Start(DateOnly date) => new DateTimeOffset(date.ToDateTime(TimeOnly.MinValue), Offset).ToUniversalTime();
}
