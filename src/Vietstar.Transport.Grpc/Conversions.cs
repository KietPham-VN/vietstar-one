using System.Globalization;
using Google.Protobuf.WellKnownTypes;

namespace Vietstar.Transport.Grpc;

/// <summary>Conversions that refuse what protobuf cannot mean (legacy <c>convert.rs</c>).</summary>
public static class Conversions
{
    public static Timestamp ToTimestamp(DateTimeOffset value) => Timestamp.FromDateTimeOffset(value);

    public static Timestamp? ToTimestamp(DateTimeOffset? value) => value is { } v ? Timestamp.FromDateTimeOffset(v) : null;

    public static DateTimeOffset? FromTimestamp(Timestamp? value)
    {
        if (value is null)
        {
            return null;
        }
        if (value.Nanos is < 0 or > 999_999_999)
        {
            throw GrpcErrors.Invalid();
        }
        try
        {
            return value.ToDateTimeOffset();
        }
        catch (InvalidOperationException)
        {
            throw GrpcErrors.Invalid();
        }
    }

    public static Duration ToDuration(TimeSpan value) => Duration.FromTimeSpan(value);

    /// <summary>Protobuf int32 page sizes: negative is invalid, zero means "server default".</summary>
    public static int PageSize(int value) => value < 0 ? throw GrpcErrors.Invalid() : value;

    public static string? NonEmpty(string value) => string.IsNullOrEmpty(value) ? null : value;

    /// <summary>A UUID in canonical text form; anything else is invalid input.</summary>
    public static Guid Uuid(string value) =>
        Guid.TryParseExact(value, "D", out var id) ? id : throw GrpcErrors.Invalid();

    public static Guid? OptionalUuid(string value) => string.IsNullOrEmpty(value) ? null : Uuid(value);

    /// <summary>A calendar date as <c>YYYY-MM-DD</c>; anything else is invalid input.</summary>
    public static DateOnly Date(string value) =>
        DateOnly.TryParseExact(value, "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out var date) ? date : throw GrpcErrors.Invalid();

    public static DateOnly? OptionalDate(string value) => string.IsNullOrEmpty(value) ? null : Date(value);
}
