namespace Vietstar.Catalog.Media;

/// <summary>The two stored renditions of a product photograph.</summary>
public enum MediaVariant
{
    Display,
    Thumbnail,
}

public static class MediaVariants
{
    public static bool TryParse(string? value, out MediaVariant variant)
    {
        switch (value)
        {
            case "display":
                variant = MediaVariant.Display;
                return true;
            case "thumbnail":
                variant = MediaVariant.Thumbnail;
                return true;
            default:
                variant = default;
                return false;
        }
    }

    public static string Code(this MediaVariant variant) => variant switch
    {
        MediaVariant.Display => "display",
        MediaVariant.Thumbnail => "thumbnail",
        _ => throw new ArgumentOutOfRangeException(nameof(variant)),
    };

    /// <summary>
    /// The public path of a photograph rendition, which the server's HTTP listener serves; the API, the website and
    /// the reverse proxy share it.
    /// </summary>
    public static string PathOf(this MediaVariant variant, Guid image) => $"/media/catalog/{image:D}/{variant.Code()}";
}

/// <summary>Object keys of one image's renditions: <c>catalog/products/{product}/{image}/{display|thumbnail}.jpg</c>.</summary>
public sealed record ImageKeys(string Display, string Thumbnail)
{
    /// <summary>Prefix of every catalog object key.</summary>
    public const string Prefix = "catalog/products";

    public static ImageKeys For(Guid product, Guid image)
    {
        var prefix = $"{Prefix}/{product:D}/{image:D}";
        return new ImageKeys($"{prefix}/display.jpg", $"{prefix}/thumbnail.jpg");
    }

    /// <summary>
    /// <c>catalog/products/{product}/{image}/{variant}.jpg</c> → image ID. Keys that do not follow the catalog layout
    /// name no image (the sweep skips them).
    /// </summary>
    public static Guid? ImageOf(string key)
    {
        ArgumentNullException.ThrowIfNull(key);
        if (!key.StartsWith(Prefix + "/", StringComparison.Ordinal))
        {
            return null;
        }
        var parts = key[(Prefix.Length + 1)..].Split('/');
        if (parts.Length != 3 || parts[2] is not ("display.jpg" or "thumbnail.jpg"))
        {
            return null;
        }
        return Domain.CatalogIds.TryParse(parts[1], out var image) ? image : null;
    }
}
