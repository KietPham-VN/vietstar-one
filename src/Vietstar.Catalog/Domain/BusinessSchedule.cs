using System.Globalization;
using Vietstar.SharedKernel;

namespace Vietstar.Catalog.Domain;

/// <summary>Opening hours within one day, as wall-clock times of the schedule's time zone.</summary>
public sealed record OpeningInterval(TimeOnly OpensAt, TimeOnly ClosesAt)
{
    /// <summary>Two 24-hour <c>HH:mm</c> times; anything else is invalid input.</summary>
    public static OpeningInterval Parse(string opensAt, string closesAt) => new(Time(opensAt), Time(closesAt));

    public override string ToString() => string.Create(CultureInfo.InvariantCulture, $"{OpensAt:HH:mm}–{ClosesAt:HH:mm}");

    // .NET reads 24:00 as midnight, the start of the day: only a time that is written back the same way is taken.
    private static TimeOnly Time(string value) =>
        TimeOnly.TryParseExact(value, "HH:mm", CultureInfo.InvariantCulture, DateTimeStyles.None, out var time)
            && time.ToString("HH:mm", CultureInfo.InvariantCulture) == value
            ? time
            : throw CatalogText.Invalid();
}

/// <summary>One weekday: open with at least one interval, or closed with none.</summary>
public sealed record BusinessDay(DayOfWeek Weekday, bool Open, IReadOnlyList<OpeningInterval> Intervals);

/// <summary>
/// The website's regular opening hours: every weekday once, Monday first. No schedule at all means the hours are not
/// configured, which is different from a week whose seven days are closed.
/// </summary>
public sealed record BusinessSchedule(string TimeZone, IReadOnlyList<BusinessDay> Days)
{
    public const int MaxIntervals = 6;
    /// <summary>What <see cref="ToText"/> stays within: seven lines of the longest name and <see cref="MaxIntervals"/> intervals.</summary>
    internal const int MaxText = 7 * (10 + (MaxIntervals * 13));

    private static readonly (DayOfWeek Weekday, string Name)[] Week =
    [
        (DayOfWeek.Monday, "Thứ hai"),
        (DayOfWeek.Tuesday, "Thứ ba"),
        (DayOfWeek.Wednesday, "Thứ tư"),
        (DayOfWeek.Thursday, "Thứ năm"),
        (DayOfWeek.Friday, "Thứ sáu"),
        (DayOfWeek.Saturday, "Thứ bảy"),
        (DayOfWeek.Sunday, "Chủ nhật"),
    ];

    /// <summary>Validates and normalizes: days from Monday, each day's intervals in time order.</summary>
    public static BusinessSchedule Parse(BusinessSchedule input)
    {
        ArgumentNullException.ThrowIfNull(input);
        if (input.TimeZone != BusinessDate.TimeZone || input.Days.Count != Week.Length)
        {
            throw CatalogText.Invalid();
        }
        // Seven entries that hold each of the seven weekdays hold none of them twice.
        var days = Week.Select(day => Day(input.Days.FirstOrDefault(d => d.Weekday == day.Weekday) ?? throw CatalogText.Invalid())).ToList();
        return new BusinessSchedule(input.TimeZone, days);
    }

    public static bool IsValid(BusinessSchedule input)
    {
        try
        {
            Parse(input);
            return true;
        }
        catch (VietstarException)
        {
            return false;
        }
    }

    /// <summary>
    /// The hours as the website shows them: a line for each run of days with the same hours, e.g.
    /// <c>Thứ sáu – Thứ bảy: 07:00–11:30, 13:00–22:00</c>.
    /// </summary>
    public string ToText()
    {
        var lines = new List<string>();
        for (var first = 0; first < Days.Count;)
        {
            var hours = Hours(Days[first]);
            var last = first;
            while (last + 1 < Days.Count && Hours(Days[last + 1]) == hours)
            {
                last++;
            }
            var names = first == last ? Week[first].Name : $"{Week[first].Name} – {Week[last].Name}";
            lines.Add($"{names}: {hours}");
            first = last + 1;
        }
        return string.Join('\n', lines);
    }

    private static string Hours(BusinessDay day) => day.Open ? string.Join(", ", day.Intervals) : "Nghỉ";

    private static BusinessDay Day(BusinessDay day)
    {
        var intervals = day.Intervals.OrderBy(i => i.OpensAt).ToList();
        if (day.Open != intervals.Count > 0
            || intervals.Count > MaxIntervals
            || intervals.Any(i => i.OpensAt >= i.ClosesAt)
            || intervals.Zip(intervals.Skip(1)).Any(pair => pair.Second.OpensAt < pair.First.ClosesAt))
        {
            throw CatalogText.Invalid();
        }
        return day with { Intervals = intervals };
    }
}
