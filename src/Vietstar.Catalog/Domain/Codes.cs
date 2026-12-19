namespace Vietstar.Catalog.Domain;

/// <summary>Equipment categories. Persisted and serialized as their snake_case codes.</summary>
public enum Category
{
    EspressoMachine,
    Grinder,
    Brewer,
    WaterTreatment,
    Accessory,
    SparePart,
}

public enum Condition
{
    New,
    Refurbished,
    Used,
}

/// <summary>Product lifecycle state.</summary>
public enum ProductStatus
{
    Draft,
    Published,
    Archived,
}

/// <summary>The fixed codes of the catalog's enumerations, exactly as stored in PostgreSQL and in receipts.</summary>
public static class CatalogCodes
{
    public static string Code(this Category category) => category switch
    {
        Category.EspressoMachine => "espresso_machine",
        Category.Grinder => "grinder",
        Category.Brewer => "brewer",
        Category.WaterTreatment => "water_treatment",
        Category.Accessory => "accessory",
        Category.SparePart => "spare_part",
        _ => throw new ArgumentOutOfRangeException(nameof(category)),
    };

    public static string Code(this Condition condition) => condition switch
    {
        Condition.New => "new",
        Condition.Refurbished => "refurbished",
        Condition.Used => "used",
        _ => throw new ArgumentOutOfRangeException(nameof(condition)),
    };

    public static string Code(this ProductStatus status) => status switch
    {
        ProductStatus.Draft => "draft",
        ProductStatus.Published => "published",
        ProductStatus.Archived => "archived",
        _ => throw new ArgumentOutOfRangeException(nameof(status)),
    };

    public static readonly IReadOnlyList<Category> Categories = Enum.GetValues<Category>();

    public static bool TryParseCategory(string? code, out Category category) => TryParse(code, Categories, Code, out category);

    public static bool TryParseCondition(string? code, out Condition condition) =>
        TryParse(code, Enum.GetValues<Condition>(), Code, out condition);

    public static bool TryParseStatus(string? code, out ProductStatus status) =>
        TryParse(code, Enum.GetValues<ProductStatus>(), Code, out status);

    public static Category ParseCategory(string? code) => TryParseCategory(code, out var value) ? value : CatalogText.Fail<Category>();

    public static Condition ParseCondition(string? code) => TryParseCondition(code, out var value) ? value : CatalogText.Fail<Condition>();

    /// <summary>A stored status; an unknown value is a database defect, not the caller's input.</summary>
    internal static ProductStatus StoredStatus(string code) =>
        TryParseStatus(code, out var value) ? value : throw new InvalidOperationException("unknown stored product status");

    internal static Category StoredCategory(string code) =>
        TryParseCategory(code, out var value) ? value : throw new InvalidOperationException("unknown stored category");

    internal static Condition StoredCondition(string code) =>
        TryParseCondition(code, out var value) ? value : throw new InvalidOperationException("unknown stored condition");

    private static bool TryParse<T>(string? code, IReadOnlyList<T> values, Func<T, string> codeOf, out T parsed) where T : struct, Enum
    {
        for (var i = 0; i < values.Count; i++)
        {
            if (string.Equals(codeOf(values[i]), code, StringComparison.Ordinal))
            {
                parsed = values[i];
                return true;
            }
        }
        parsed = default;
        return false;
    }
}
