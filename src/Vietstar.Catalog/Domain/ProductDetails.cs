using System.Text.Json.Serialization;
using Vietstar.Application;

namespace Vietstar.Catalog.Domain;

/// <summary>Catalog limits (legacy <c>domain.rs</c>).</summary>
public static class CatalogLimits
{
    /// <summary>Images per product; the cover is the first.</summary>
    public const int MaxImagesPerProduct = 12;
    public const int MaxSpecifications = 40;
    public const long MaxPriceVnd = 1_000_000_000_000;
}

/// <summary>Lowercase ASCII words joined by single hyphens, 3 to 120 characters.</summary>
public sealed record Slug
{
    private Slug(string value) => Value = value;

    public string Value { get; }

    public static Slug Parse(string raw) => TryParse(raw) ?? CatalogText.Fail<Slug>();

    public static Slug? TryParse(string? raw)
    {
        if (raw is null)
        {
            return null;
        }
        var value = raw.Trim();
        if (value.Length is < 3 or > 120)
        {
            return null;
        }
        foreach (var word in value.Split('-'))
        {
            if (word.Length == 0 || !word.All(static c => c is (>= 'a' and <= 'z') or (>= '0' and <= '9')))
            {
                return null;
            }
        }
        return new Slug(value);
    }

    public override string ToString() => Value;
}

/// <summary>A technical specification line. Stored and fingerprinted as <c>{"label","value"}</c>.</summary>
public sealed record Specification(
    [property: JsonPropertyName("label")] string Label,
    [property: JsonPropertyName("value")] string Value);

/// <summary>Unvalidated product fields as they arrive from a client.</summary>
public sealed record ProductInput
{
    public string Slug { get; init; } = string.Empty;
    public string Name { get; init; } = string.Empty;
    public string Brand { get; init; } = string.Empty;
    public string Model { get; init; } = string.Empty;
    /// <summary>A category code; empty or unknown is invalid.</summary>
    public string Category { get; init; } = string.Empty;
    public string Condition { get; init; } = string.Empty;
    public string Summary { get; init; } = string.Empty;
    public string Description { get; init; } = string.Empty;
    public IReadOnlyList<Specification> Specifications { get; init; } = [];
    public long? PriceVnd { get; init; }
}

/// <summary>The editable fields of a product, validated and normalized exactly like the legacy <c>ProductDetails</c>.</summary>
public sealed record ProductDetails
{
    public required Slug Slug { get; init; }
    public required string Name { get; init; }
    public required string Brand { get; init; }
    public required string Model { get; init; }
    public required Category Category { get; init; }
    public required Condition Condition { get; init; }
    public required string Summary { get; init; }
    public required string Description { get; init; }
    public required IReadOnlyList<Specification> Specifications { get; init; }
    public required long? PriceVnd { get; init; }

    public static ProductDetails Parse(ProductInput input)
    {
        ArgumentNullException.ThrowIfNull(input);
        var name = CatalogText.Text(input.Name, 200, multiline: false);
        if (name.Length == 0)
        {
            throw CatalogText.Invalid();
        }
        if (input.Specifications is null || input.Specifications.Count > CatalogLimits.MaxSpecifications)
        {
            throw CatalogText.Invalid();
        }
        var specifications = new List<Specification>(input.Specifications.Count);
        foreach (var raw in input.Specifications)
        {
            var label = CatalogText.Text(raw?.Label ?? throw CatalogText.Invalid(), 80, multiline: false);
            var value = CatalogText.Text(raw.Value ?? throw CatalogText.Invalid(), 300, multiline: false);
            if (label.Length == 0 || value.Length == 0)
            {
                throw CatalogText.Invalid();
            }
            specifications.Add(new Specification(label, value));
        }
        if (input.PriceVnd is { } price && price is < 0 or > CatalogLimits.MaxPriceVnd)
        {
            throw CatalogText.Invalid();
        }
        return new ProductDetails
        {
            Slug = Slug.Parse(input.Slug),
            Name = name,
            Brand = CatalogText.Text(input.Brand, 100, multiline: false),
            Model = CatalogText.Text(input.Model, 100, multiline: false),
            Category = CatalogCodes.ParseCategory(input.Category),
            Condition = CatalogCodes.ParseCondition(input.Condition),
            Summary = CatalogText.Text(input.Summary, 300, multiline: false),
            Description = CatalogText.Text(input.Description, 10_000, multiline: true),
            Specifications = specifications,
            PriceVnd = input.PriceVnd,
        };
    }

    public static bool IsValid(ProductInput? input)
    {
        if (input is null)
        {
            return false;
        }
        try
        {
            Parse(input);
            return true;
        }
        catch (Vietstar.SharedKernel.VietstarException)
        {
            return false;
        }
    }

    /// <summary>
    /// Stable bytes describing these fields, for idempotency fingerprints: the legacy
    /// <c>serde_json::to_vec(json!([slug, name, brand, model, category, condition, summary, description, specifications, price_vnd]))</c>.
    /// </summary>
    public byte[] Canonical()
    {
        var json = CanonicalJson.Array()
            .Text(Slug.Value)
            .Text(Name)
            .Text(Brand)
            .Text(Model)
            .Text(Category.Code())
            .Text(Condition.Code())
            .Text(Summary)
            .Text(Description)
            .BeginArray();
        foreach (var specification in Specifications)
        {
            json.BeginObject().Key("label").Text(specification.Label).Key("value").Text(specification.Value).EndObject();
        }
        return json.EndArray().NumberOrNull(PriceVnd).EndArray().ToUtf8Bytes();
    }
}

/// <summary>Image alternative text: trimmed, at most 200 characters, single line.</summary>
public static class AltText
{
    public static string Parse(string raw) => CatalogText.Text(raw, 200, multiline: false);

    public static bool IsValid(string? raw)
    {
        if (raw is null)
        {
            return false;
        }
        try
        {
            Parse(raw);
            return true;
        }
        catch (Vietstar.SharedKernel.VietstarException)
        {
            return false;
        }
    }
}
