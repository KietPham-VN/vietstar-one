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

    /// <summary>
    /// The first and last days a period may name: those whose start and end are instants <see cref="DateTimeOffset"/> can
    /// hold. Midnight of 0001-01-01 at UTC+07:00 is before the first one, the end of 9999-12-31 after the last.
    /// </summary>
    public static readonly DateOnly First = new(1, 1, 2);

    /// <inheritdoc cref="First"/>
    public static readonly DateOnly Last = new(9999, 12, 30);

    private static readonly TimeSpan Offset = TimeSpan.FromHours(7);

    public static DateOnly Of(DateTimeOffset instant) => DateOnly.FromDateTime(instant.ToOffset(Offset).DateTime);

    /// <summary>The instant a business date begins (midnight at the branch time zone), in UTC.</summary>
    public static DateTimeOffset Start(DateOnly date) => new DateTimeOffset(date.ToDateTime(TimeOnly.MinValue), Offset).ToUniversalTime();

    /// <summary>The instant a business date ends, which belongs to the next day.</summary>
    public static DateTimeOffset End(DateOnly date) => Start(date.AddDays(1));

    /// <summary>Whether two optional days, both included, are a period a query can ask for: supported and in order.</summary>
    public static bool IsPeriod(DateOnly? from, DateOnly? to) =>
        (from is not { } first || Supported(first)) && (to is not { } last || Supported(last)) && !(from > to);

    private static bool Supported(DateOnly date) => date >= First && date <= Last;
}
