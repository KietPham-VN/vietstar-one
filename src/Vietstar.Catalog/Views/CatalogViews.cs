using System.Globalization;
using System.Text.Json;
using System.Text.Json.Serialization;
using Vietstar.Catalog.Domain;

namespace Vietstar.Catalog.Views;

// Read models returned by catalog commands and queries. Their snake_case JSON (with the receipt codec's options)
// is byte-for-byte the legacy serde shape, so idempotency receipts written by either implementation replay in
// the other; timestamps use chrono's RFC 3339 form.

public sealed record ImageView(
    Guid Id,
    int Position,
    string AltText,
    int Width,
    int Height);

public sealed record ProductView(
    Guid Id,
    string Slug,
    string Name,
    string Brand,
    string Model,
    Category Category,
    Condition Condition,
    string Summary,
    string Description,
    IReadOnlyList<Specification> Specifications,
    long? PriceVnd,
    ProductStatus Status,
    [property: JsonConverter(typeof(Rfc3339NullableConverter))] DateTimeOffset? PublishedAt,
    long Version,
    [property: JsonConverter(typeof(Rfc3339Converter))] DateTimeOffset CreatedAt,
    [property: JsonConverter(typeof(Rfc3339Converter))] DateTimeOffset UpdatedAt,
    IReadOnlyList<ImageView> Images);

/// <summary>A row of a product list, with its cover image (position 0) and image count.</summary>
public sealed record ProductSummary(
    Guid Id,
    string Slug,
    string Name,
    string Brand,
    string Model,
    Category Category,
    Condition Condition,
    string Summary,
    long? PriceVnd,
    ProductStatus Status,
    DateTimeOffset? PublishedAt,
    long Version,
    DateTimeOffset UpdatedAt,
    ImageView? Cover,
    long ImageCount);

public sealed record ProductPage(IReadOnlyList<ProductSummary> Products, string? NextCursor);

public sealed record SiteContactView(
    string CompanyName,
    string Phone,
    string Email,
    string Address,
    string BusinessHours,
    string MapUrl,
    string ZaloPhone,
    long Version,
    DateTimeOffset? UpdatedAt)
{
    /// <summary>Before the details are first saved: every field empty, version 0.</summary>
    public static readonly SiteContactView Empty = new("", "", "", "", "", "", "", 0, null);
}

/// <summary>Result of an image upload: the product and the image the call stored.</summary>
public sealed record UploadedImage(ProductView Product, Guid ImageId);

/// <summary>A published product's address and last change, for the sitemap.</summary>
public sealed record PublishedEntry(string Slug, DateTimeOffset UpdatedAt);

/// <summary>What the sitemap index lists: how many products are published and which categories have one.</summary>
public sealed record PublishedSummary(long Count, IReadOnlyList<string> Categories);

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
        var ticks = utc.Ticks % TimeSpan.TicksPerSecond;
        var fraction = ticks == 0 ? string.Empty
            : ticks % TimeSpan.TicksPerMillisecond == 0 ? "." + (ticks / TimeSpan.TicksPerMillisecond).ToString("D3", CultureInfo.InvariantCulture)
            : ticks % 10 == 0 ? "." + (ticks / 10).ToString("D6", CultureInfo.InvariantCulture)
            : "." + (ticks * 100).ToString("D9", CultureInfo.InvariantCulture);
        return utc.ToString("yyyy-MM-dd'T'HH:mm:ss", CultureInfo.InvariantCulture) + fraction + "Z";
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
