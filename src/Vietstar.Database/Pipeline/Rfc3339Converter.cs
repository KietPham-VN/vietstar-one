using System.Globalization;
using System.Text.Json;
using System.Text.Json.Serialization;

namespace Vietstar.Database.Pipeline;

/// <summary>chrono's <c>DateTime&lt;Utc&gt;</c> serialization: RFC 3339, <c>Z</c>, fraction only when non-zero (3, 6 or 9 digits).</summary>
public sealed class Rfc3339Converter : JsonConverter<DateTimeOffset>
{
    public override DateTimeOffset Read(ref Utf8JsonReader reader, Type typeToConvert, JsonSerializerOptions options) =>
        reader.GetDateTimeOffset().ToUniversalTime();

    public override void Write(Utf8JsonWriter writer, DateTimeOffset value, JsonSerializerOptions options)
    {
        ArgumentNullException.ThrowIfNull(writer);
        writer.WriteStringValue(Format(value));
    }

    public static string Format(DateTimeOffset value)
    {
        var utc = value.ToUniversalTime();
        return utc.ToString("yyyy-MM-dd'T'HH:mm:ss", CultureInfo.InvariantCulture) + Fraction(utc.Ticks % TimeSpan.TicksPerSecond) + "Z";
    }

    private static string Fraction(long ticks)
    {
        if (ticks == 0)
        {
            return string.Empty;
        }
        if (ticks % TimeSpan.TicksPerMillisecond == 0)
        {
            return "." + (ticks / TimeSpan.TicksPerMillisecond).ToString("D3", CultureInfo.InvariantCulture);
        }
        return ticks % 10 == 0
            ? "." + (ticks / 10).ToString("D6", CultureInfo.InvariantCulture)
            : "." + (ticks * 100).ToString("D9", CultureInfo.InvariantCulture);
    }
}

public sealed class Rfc3339NullableConverter : JsonConverter<DateTimeOffset?>
{
    public override bool HandleNull => true;

    public override DateTimeOffset? Read(ref Utf8JsonReader reader, Type typeToConvert, JsonSerializerOptions options) =>
        reader.TokenType == JsonTokenType.Null ? null : reader.GetDateTimeOffset().ToUniversalTime();

    public override void Write(Utf8JsonWriter writer, DateTimeOffset? value, JsonSerializerOptions options)
    {
        ArgumentNullException.ThrowIfNull(writer);
        if (value is { } v)
        {
            writer.WriteStringValue(Rfc3339Converter.Format(v));
        }
        else
        {
            writer.WriteNullValue();
        }
    }
}
