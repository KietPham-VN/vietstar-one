using System.Numerics;
using System.Security.Cryptography;
using ImageMagick;
using Vietstar.SharedKernel;

namespace Vietstar.Catalog.Media;

/// <summary>An encoded WebP rendition.</summary>
public sealed record EncodedWebp(MediaVariant Variant, byte[] Bytes);

/// <summary>The renditions of an upload, the display rendition's size and the source's size and digest.</summary>
public sealed record ProcessedImage(
    byte[] Display, byte[] Thumbnail, IReadOnlyList<EncodedWebp> Webp, int Width, int Height, int SourceBytes, byte[] SourceSha256);

/// <summary>
/// Product photograph processing (legacy <c>media.rs</c>). Uploads are recognized by their signature (JPEG, PNG or
/// WebP only, never a client claim), bounded from the header before any pixel is decoded (10 MiB, 50 megapixels,
/// 12,000 pixels per side, at least 200 pixels on the short side), rotated upright from their EXIF orientation,
/// flattened onto white, stripped of every profile and re-encoded as two JPEG renditions (1600 and 480 pixels,
/// quality 85) and up to three WebP ones (<see cref="WebpRenditions"/>). The original bytes are never stored, so camera metadata such as GPS position is discarded.
/// CPU-bound: call it off the request thread.
/// </summary>
public static class ImageProcessor
{
    /// <summary>Largest accepted upload.</summary>
    public const int MaxUploadBytes = 10 * 1024 * 1024;

    /// <summary>Shortest accepted side of an upload, in pixels.</summary>
    public const int MinDimension = 200;

    public const int MaxDimension = 12_000;

    /// <summary>Largest accepted decoded image (50 megapixels), checked from the header before decoding.</summary>
    public const long MaxPixels = 50_000_000;

    private const ulong MaxDecodeBytes = 512UL * 1024 * 1024;
    private const uint DisplayEdge = 1600;
    private const uint ThumbnailEdge = 480;
    private const uint JpegQuality = 85;

    /// <summary>
    /// Looks like the JPEGs at quality 85 (structural similarity 0.985 against 0.983 at 480 pixels) with about 30 % fewer
    /// bytes. AVIF of the same look saves 10 % more and takes fifteen times as long to encode, so it is not made.
    /// </summary>
    private const uint WebpQuality = 80;

    static ImageProcessor()
    {
        // Process-wide decoder limits against decompression bombs, below which the header checks already refuse.
        ResourceLimits.Width = MaxDimension;
        ResourceLimits.Height = MaxDimension;
        ResourceLimits.Area = (ulong)MaxPixels;
        // A few images per list: the decoder is asked for the first frame only.
        ResourceLimits.ListLength = 8;
        ResourceLimits.Memory = MaxDecodeBytes;
        ResourceLimits.MaxMemoryRequest = MaxDecodeBytes / 2;
        // Never page the pixel cache to temporary files.
        ResourceLimits.Disk = 0;
        ResourceLimits.MaxProfileSize = 4 * 1024 * 1024;
    }

    /// <summary>Decodes, validates and re-encodes an upload. Invalid or unsupported content is <see cref="ErrorCode.InvalidInput"/>.</summary>
    /// <remarks>Reads <paramref name="memory"/> where it lies (the upload message's own buffer): no copy is made.</remarks>
    public static ProcessedImage Process(ReadOnlyMemory<byte> memory)
    {
        var source = memory.Span;
        if (source.Length == 0 || source.Length > MaxUploadBytes)
        {
            throw Invalid();
        }
        var format = Sniff(source) ?? throw Invalid();
        var settings = new MagickReadSettings { Format = format, FrameIndex = 0, FrameCount = 1 };
        try
        {
            // The header alone, as MagickImageInfo reads it (which has no overload for a span with settings).
            using (var info = new MagickImage())
            {
                info.Ping(source, settings);
                if (info.Width > MaxDimension || info.Height > MaxDimension || (ulong)info.Width * info.Height > MaxPixels
                    || Math.Min(info.Width, info.Height) < MinDimension)
                {
                    throw Invalid();
                }
                DecodeReduced(settings, info.Width, info.Height);
            }
            using var image = new MagickImage(source, settings);
            image.AutoOrient();
            Normalize(image);
            // The thumbnail is derived from the display rendition, not from the full-size image again.
            Fit(image, DisplayEdge);
            using var thumbnail = image.Clone();
            Fit(thumbnail, ThumbnailEdge);
            return new ProcessedImage(
                Encode(image, MagickFormat.Jpeg, JpegQuality),
                Encode(thumbnail, MagickFormat.Jpeg, JpegQuality),
                EncodeWebp(image),
                checked((int)image.Width),
                checked((int)image.Height),
                source.Length,
                SHA256.HashData(source));
        }
        catch (MagickException error)
        {
            throw new VietstarException(ErrorCode.InvalidInput, "the upload is not a supported image", error);
        }
    }

    /// <summary>
    /// The WebP renditions of a photograph stored before there were any, from its display rendition. Bytes that are no
    /// JPEG are <see cref="ErrorCode.InvalidInput"/>.
    /// </summary>
    public static IReadOnlyList<EncodedWebp> WebpOf(ReadOnlyMemory<byte> display)
    {
        try
        {
            using var image = new MagickImage(display.Span, new MagickReadSettings { Format = MagickFormat.Jpeg });
            return EncodeWebp(image);
        }
        catch (MagickException error)
        {
            throw new VietstarException(ErrorCode.InvalidInput, "the stored rendition is not a JPEG", error);
        }
    }

    /// <summary>The format from the file's signature: JPEG, PNG or WebP; anything else is refused.</summary>
    public static MagickFormat? Sniff(ReadOnlySpan<byte> source)
    {
        if (source.StartsWith((ReadOnlySpan<byte>)[0xFF, 0xD8, 0xFF]))
        {
            return MagickFormat.Jpeg;
        }
        if (source.StartsWith((ReadOnlySpan<byte>)[0x89, (byte)'P', (byte)'N', (byte)'G', 0x0D, 0x0A, 0x1A, 0x0A]))
        {
            return MagickFormat.Png;
        }
        if (source.Length >= 12 && source[..4].SequenceEqual("RIFF"u8) && source[8..12].SequenceEqual("WEBP"u8))
        {
            return MagickFormat.WebP;
        }
        return null;
    }

    /// <summary>
    /// Lets the JPEG decoder leave out detail the display rendition cannot show: it halves the image, once or several
    /// times, while it decodes, and never below the rendition's size. A phone's photograph then takes a quarter of the
    /// pixels and a third less time (tests/Vietstar.Benchmarks). Other formats ignore the setting.
    /// </summary>
    private static void DecodeReduced(MagickReadSettings settings, uint width, uint height)
    {
        var factor = BitOperations.RoundUpToPowerOf2((Math.Max(width, height) / DisplayEdge) + 1) / 2;
        if (factor > 1)
        {
            settings.SetDefine(MagickFormat.Jpeg, "size", new MagickGeometry(width / factor, height / factor).ToString());
        }
    }

    /// <summary>8-bit sRGB without transparency (composited onto white), profiles or comments.</summary>
    private static void Normalize(MagickImage image)
    {
        if (image.ColorSpace is ColorSpace.CMYK or ColorSpace.Gray or ColorSpace.LinearGray)
        {
            image.ColorSpace = ColorSpace.sRGB;
        }
        if (image.HasAlpha)
        {
            image.BackgroundColor = MagickColors.White;
            image.Alpha(AlphaAction.Remove);
            image.Alpha(AlphaAction.Off);
        }
        image.Strip();
        image.Depth = 8;
        image.ColorType = ColorType.TrueColor;
    }

    /// <summary>Scales down to fit a square of <paramref name="edge"/> pixels (Lanczos); never scales up.</summary>
    private static void Fit(IMagickImage<byte> image, uint edge)
    {
        if (image.Width <= edge && image.Height <= edge)
        {
            return;
        }
        image.FilterType = FilterType.Lanczos;
        image.Resize(new MagickGeometry(edge, edge));
    }

    private static EncodedWebp[] EncodeWebp(MagickImage display) =>
    [
        .. WebpRenditions.Of(checked((int)display.Width), checked((int)display.Height)).Select(rendition =>
        {
            using var scaled = display.Clone();
            Fit(scaled, rendition.Edge);
            return new EncodedWebp(rendition.Variant, Encode(scaled, MagickFormat.WebP, WebpQuality));
        }),
    ];

    private static byte[] Encode(IMagickImage<byte> image, MagickFormat format, uint quality)
    {
        image.Quality = quality;
        image.Strip();
        return image.ToByteArray(format);
    }

    private static VietstarException Invalid() => new(ErrorCode.InvalidInput);
}
