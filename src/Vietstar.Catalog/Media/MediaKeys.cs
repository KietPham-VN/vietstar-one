namespace Vietstar.Catalog.Media;

/// <summary>
/// The stored renditions of a product photograph: two JPEGs, which every photograph has, and WebP renditions named after
/// the square they fit into (<see cref="WebpRenditions"/>).
/// </summary>
public enum MediaVariant
{
    Display,
    Thumbnail,
    Webp480,
    Webp800,
    Webp1200,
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
            case "webp-480":
                variant = MediaVariant.Webp480;
                return true;
            case "webp-800":
                variant = MediaVariant.Webp800;
                return true;
            case "webp-1200":
                variant = MediaVariant.Webp1200;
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
        MediaVariant.Webp480 => "webp-480",
        MediaVariant.Webp800 => "webp-800",
        MediaVariant.Webp1200 => "webp-1200",
        _ => throw new ArgumentOutOfRangeException(nameof(variant)),
    };

    public static string ContentType(this MediaVariant variant) =>
        variant is MediaVariant.Display or MediaVariant.Thumbnail ? "image/jpeg" : "image/webp";

    /// <summary>
    /// The public path of a photograph rendition, which the server's HTTP listener serves; the API, the website and
    /// the reverse proxy share it.
    /// </summary>
    public static string PathOf(this MediaVariant variant, Guid image) => $"/media/catalog/{image:D}/{variant.Code()}";
}

/// <summary>One WebP rendition of a photograph: the square it fits into and its width in pixels.</summary>
public readonly record struct WebpRendition(MediaVariant Variant, uint Edge, int Width);

/// <summary>
/// The WebP renditions the website's <c>srcset</c> offers. 480 pixels fill a card on a desktop, 800 a phone's width at
/// double density, 1200 the product page and phones at triple density. The full-size picture stays the JPEG.
/// </summary>
public static class WebpRenditions
{
    private static readonly (MediaVariant Variant, uint Edge)[] Edges =
        [(MediaVariant.Webp480, 480), (MediaVariant.Webp800, 800), (MediaVariant.Webp1200, 1200)];

    /// <summary>
    /// The renditions of a photograph whose display rendition has this size, smallest first. None is scaled up: the
    /// first that holds the photograph at its own size is the last.
    /// </summary>
    public static IEnumerable<WebpRendition> Of(int width, int height)
    {
        var longest = Math.Max(Math.Max(width, height), 1);
        foreach (var (variant, edge) in Edges)
        {
            var scale = Math.Min(1.0, (double)edge / longest);
            yield return new WebpRendition(variant, edge, Math.Max(1, (int)Math.Round(width * scale, MidpointRounding.AwayFromZero)));
            if (edge >= longest)
            {
                yield break;
            }
        }
    }
}

/// <summary>
/// Object keys of one image's renditions: <c>catalog/products/{product}/{image}/{display|thumbnail}.jpg</c>, which its
/// row records, and <c>{webp-480|webp-800|webp-1200}.webp</c> beside them.
/// </summary>
public sealed record ImageKeys(string Display, string Thumbnail)
{
    /// <summary>The key of every rendition an image can have; some of the WebP ones may not exist.</summary>
    public IReadOnlyList<string> All() => [.. Enum.GetValues<MediaVariant>().Select(Of)];

    public string Of(MediaVariant variant) => variant switch
    {
        MediaVariant.Display => Display,
        MediaVariant.Thumbnail => Thumbnail,
        _ => $"{Display[..(Display.LastIndexOf('/', StringComparison.Ordinal) + 1)]}{variant.Code()}.webp",
    };

    /// <summary>Prefix of every catalog object key.</summary>
    public const string Prefix = "catalog/products";

    public static ImageKeys For(Guid product, Guid image)
    {
        var prefix = $"{Prefix}/{product:D}/{image:D}";
        return new ImageKeys($"{prefix}/display.jpg", $"{prefix}/thumbnail.jpg");
    }

    /// <summary>
    /// <c>catalog/products/{product}/{image}/{rendition}</c> → image ID. Keys that do not follow the catalog layout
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
        if (parts.Length != 3 || parts[2] is not ("display.jpg" or "thumbnail.jpg" or "webp-480.webp" or "webp-800.webp" or "webp-1200.webp"))
        {
            return null;
        }
        return Domain.CatalogIds.TryParse(parts[1], out var image) ? image : null;
    }
}
