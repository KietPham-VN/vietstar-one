using System.Text.Json.Serialization;
using Vietstar.Catalog.Domain;
using Vietstar.Database.Pipeline;

namespace Vietstar.Catalog.Views;

// Read models returned by catalog commands and queries. Their snake_case JSON (with the receipt codec's options)
// is byte-for-byte the legacy serde shape, so idempotency receipts written by either implementation replay in
// the other; timestamps use chrono's RFC 3339 form.

public sealed record ImageView(
    Guid Id,
    int Position,
    string AltText,
    int Width,
    int Height,
    // Left out when false, so a receipt of a photograph without WebP keeps the recorded shape.
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingDefault)] bool HasWebp = false);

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

/// <summary>The website's contact details. <c>BusinessHours</c> is the text to display: the schedule's own when there is one.</summary>
public sealed record SiteContactView(
    string CompanyName,
    string Phone,
    string Email,
    string Address,
    string BusinessHours,
    string MapUrl,
    string ZaloPhone,
    long Version,
    DateTimeOffset? UpdatedAt,
    BusinessSchedule? BusinessSchedule)
{
    /// <summary>Before the details are first saved: every field empty, version 0.</summary>
    public static readonly SiteContactView Empty = new("", "", "", "", "", "", "", 0, null, null);
}

/// <summary>Result of an image upload: the product and the image the call stored.</summary>
public sealed record UploadedImage(ProductView Product, Guid ImageId);

/// <summary>A published product's address and last change, for the sitemap.</summary>
public sealed record PublishedEntry(string Slug, DateTimeOffset UpdatedAt);

/// <summary>What the sitemap index lists: how many products are published and which categories have one.</summary>
public sealed record PublishedSummary(long Count, IReadOnlyList<string> Categories);

/// <summary>The consent wording the website form shows now, and its version, which the visitor's submission echoes.</summary>
public sealed record LeadConsentView(string Version, string Text);

/// <summary>A lead as staff see it. Expired leads are never shown.</summary>
public sealed record LeadView(
    Guid Id,
    string Name,
    string Phone,
    string Note,
    LeadSource Source,
    ZaloStatus Zalo,
    DateTimeOffset? ZaloCheckedAt,
    DateTimeOffset? ContactedAt,
    DateTimeOffset CreatedAt,
    DateTimeOffset ExpiresAt,
    long Version);

public sealed record LeadPage(IReadOnlyList<LeadView> Leads, string? NextCursor);
