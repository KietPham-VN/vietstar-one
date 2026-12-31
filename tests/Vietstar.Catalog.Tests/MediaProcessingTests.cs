using System.Diagnostics;
using ImageMagick;
using Microsoft.Extensions.Primitives;
using Vietstar.Catalog.Media;
using Vietstar.Server.Catalog;
using Vietstar.Catalog.Tests.Support;
using Vietstar.SharedKernel;

namespace Vietstar.Catalog.Tests;

/// <summary>Ports of the legacy <c>media.rs</c> unit tests, plus image limits and the rendition cache tag.</summary>
public sealed class MediaProcessingTests(ITestOutputHelper output)
{
    private static MagickImageInfo Info(byte[] jpeg) => new(jpeg);

    [Fact]
    public void variants_have_one_public_path()
    {
        var image = Guid.Parse("0193b6a0-0000-7000-8000-000000000002");
        Assert.Equal("/media/catalog/0193b6a0-0000-7000-8000-000000000002/display", MediaVariant.Display.PathOf(image));
        foreach (var variant in Enum.GetValues<MediaVariant>())
        {
            Assert.True(MediaVariants.TryParse(variant.Code(), out var parsed));
            Assert.Equal(variant, parsed);
        }
        Assert.False(MediaVariants.TryParse("original", out _));
        Assert.False(MediaVariants.TryParse("Display", out _));
        Assert.False(MediaVariants.TryParse("webp-960", out _));
        Assert.Throws<ArgumentOutOfRangeException>(() => ((MediaVariant)99).Code());
        Assert.Equal(["image/jpeg", "image/jpeg", "image/webp", "image/webp", "image/webp"],
            Enum.GetValues<MediaVariant>().Select(MediaVariants.ContentType));
    }

    [Theory]
    [InlineData(1600, 1067, "480:480 800:800 1200:1200")]
    [InlineData(1067, 1600, "480:320 800:534 1200:800")]
    [InlineData(1200, 900, "480:480 800:800 1200:1200")]
    [InlineData(640, 480, "480:480 800:640")] // At its own size once, not twice.
    [InlineData(480, 360, "480:480")]
    [InlineData(300, 200, "480:300")]
    [InlineData(27, 1600, "480:8 800:14 1200:20")]
    public void webp_renditions_follow_from_the_size_of_the_photograph(int width, int height, string expected) =>
        Assert.Equal(expected, string.Join(' ', WebpRenditions.Of(width, height).Select(r => $"{r.Edge}:{r.Width}")));

    [Fact]
    public void uploads_get_webp_renditions_that_are_smaller_and_look_the_same()
    {
        var processed = ImageProcessor.Process(TestImages.PhotoPng(1600, 1200));
        Assert.Equal([MediaVariant.Webp480, MediaVariant.Webp800, MediaVariant.Webp1200], processed.Webp.Select(w => w.Variant));
        foreach (var (webp, rendition) in processed.Webp.Zip(WebpRenditions.Of(processed.Width, processed.Height)))
        {
            Assert.Equal(rendition.Variant, webp.Variant);
            Assert.Equal(MagickFormat.WebP, ImageProcessor.Sniff(webp.Bytes));
            Assert.Equal((uint)rendition.Width, Info(webp.Bytes).Width);
            using var expected = new MagickImage(processed.Display);
            expected.Resize(new MagickGeometry(rendition.Edge, rendition.Edge));
            using var actual = new MagickImage(webp.Bytes);
            Assert.InRange(actual.Compare(expected, ErrorMetric.RootMeanSquared), 0, 0.02);
        }
        Assert.True(processed.Webp[0].Bytes.Length < processed.Thumbnail.Length, $"{processed.Webp[0].Bytes.Length} of {processed.Thumbnail.Length} bytes");
        // Those made later from the stored JPEG are the same renditions.
        Assert.Equal(processed.Webp.Select(w => (w.Variant, Info(w.Bytes).Width, Info(w.Bytes).Height)),
            ImageProcessor.WebpOf(processed.Display).Select(w => (w.Variant, Info(w.Bytes).Width, Info(w.Bytes).Height)));
        Assert.Equal(ErrorCode.InvalidInput, Assert.Throws<VietstarException>(() => ImageProcessor.WebpOf("x"u8.ToArray())).Code);
    }

    [Fact]
    public void uploads_are_reencoded_as_bounded_jpeg_variants()
    {
        var processed = ImageProcessor.Process(TestImages.TransparentPng(2400, 1200));
        Assert.Equal((1600, 800), (processed.Width, processed.Height));
        foreach (var variant in new[] { processed.Display, processed.Thumbnail })
        {
            Assert.Equal(MagickFormat.Jpeg, ImageProcessor.Sniff(variant));
            Assert.Equal(MagickFormat.Jpeg, Info(variant).Format);
        }
        Assert.Equal((1600u, 800u), (Info(processed.Display).Width, Info(processed.Display).Height));
        using var thumbnail = new MagickImage(processed.Thumbnail);
        Assert.Equal((480u, 240u), (thumbnail.Width, thumbnail.Height));
        // Fully transparent pixels become white rather than black.
        var pixel = thumbnail.GetPixels().GetPixel(10, 10).ToColor()!;
        Assert.True(pixel.R > 245 && pixel.G > 245 && pixel.B > 245, pixel.ToString());
        Assert.Equal(global::System.Security.Cryptography.SHA256.HashData(TestImages.TransparentPng(2400, 1200)), processed.SourceSha256);
    }

    [Fact]
    public void camera_metadata_is_not_kept()
    {
        byte[] jpeg;
        using (var black = new MagickImage(MagickColors.Black, 320, 240))
        {
            black.Quality = 90;
            jpeg = black.ToByteArray(MagickFormat.Jpeg);
        }
        var tagged = TestImages.WithApp1(jpeg, "Exif\0\0MM\0*GPSLatitude 10.7769 GPSLongitude 106.7009"u8.ToArray());
        Assert.True(Contains(tagged, "GPS"u8));
        // 320 × 240 is below the 200-pixel minimum only on neither side: it is accepted.
        var processed = ImageProcessor.Process(tagged);
        foreach (var variant in new[] { processed.Display, processed.Thumbnail }.Concat(processed.Webp.Select(w => w.Bytes)))
        {
            Assert.False(Contains(variant, "Exif"u8));
            Assert.False(Contains(variant, "GPS"u8));
        }
    }

    [Fact]
    public void decompression_bombs_are_rejected_from_the_header()
    {
        // 8000 × 8000 = 64 megapixels in a tiny, highly compressible PNG.
        var bomb = TestImages.BlackPng(8000, 8000);
        Assert.True(bomb.Length < ImageProcessor.MaxUploadBytes);
        var before = Process.GetCurrentProcess().PeakWorkingSet64;
        var started = Stopwatch.StartNew();
        Assert.Equal(ErrorCode.InvalidInput, Assert.Throws<VietstarException>(() => ImageProcessor.Process(bomb)).Code);
        // Refused from the header: no 64-megapixel decode happened.
        Assert.True(started.Elapsed < TimeSpan.FromSeconds(5), started.Elapsed.ToString());
        output.WriteLine($"bomb ({bomb.Length} bytes) refused in {started.Elapsed.TotalMilliseconds:F1} ms; peak working set grew {(Process.GetCurrentProcess().PeakWorkingSet64 - before) / (1024 * 1024)} MiB");
    }

    [Fact]
    public void images_beyond_the_side_and_pixel_limits_are_rejected()
    {
        // 12,001 pixels on one side, few pixels in all.
        Assert.Equal(ErrorCode.InvalidInput, Assert.Throws<VietstarException>(() => ImageProcessor.Process(TestImages.BlackPng(12_001, 200))).Code);
        Assert.Equal(ErrorCode.InvalidInput, Assert.Throws<VietstarException>(() => ImageProcessor.Process(TestImages.BlackPng(200, 12_001))).Code);
        // 12,000 × 4,200 = 50.4 megapixels: within the side limit, above the pixel limit.
        Assert.Equal(ErrorCode.InvalidInput, Assert.Throws<VietstarException>(() => ImageProcessor.Process(TestImages.BlackPng(12_000, 4_200))).Code);
        // The longest accepted side.
        var wide = ImageProcessor.Process(TestImages.BlackPng(12_000, 200));
        Assert.Equal((1600, 27), (wide.Width, wide.Height));
    }

    [Fact]
    public void only_catalog_rendition_keys_name_an_image()
    {
        var (product, image) = (UuidV7.New(), UuidV7.New());
        var keys = ImageKeys.For(product, image);
        Assert.Equal($"catalog/products/{product}/{image}/display.jpg", keys.Display);
        Assert.Equal($"catalog/products/{product}/{image}/webp-800.webp", keys.Of(MediaVariant.Webp800));
        Assert.Equal(5, keys.All().Distinct().Count());
        Assert.All(keys.All(), key => Assert.Equal(image, ImageKeys.ImageOf(key)));
        Assert.Null(ImageKeys.ImageOf($"catalog/products/{product}/{image}/original.png"));
        Assert.Null(ImageKeys.ImageOf($"catalog/products/{product}/not-an-id/display.jpg"));
        Assert.Null(ImageKeys.ImageOf("other/display.jpg"));
    }

    [Fact]
    public void small_images_are_not_upscaled()
    {
        var processed = ImageProcessor.Process(TestImages.TransparentPng(400, 300));
        Assert.Equal((400, 300), (processed.Width, processed.Height));
        using var thumbnail = new MagickImage(processed.Thumbnail);
        Assert.Equal((400u, 300u), (thumbnail.Width, thumbnail.Height));
    }

    [Fact]
    public void non_images_tiny_images_and_oversized_uploads_are_rejected()
    {
        var truncated = TestImages.TransparentPng(400, 400)[..64];
        foreach (var bad in new[]
        {
            Array.Empty<byte>(),
            "<svg xmlns='http://www.w3.org/2000/svg'/>"u8.ToArray(),
            "GIF89a\u0001\u0000\u0001\u0000"u8.ToArray(),
            TestImages.TransparentPng(150, 900),
            Enumerable.Repeat((byte)0xFF, ImageProcessor.MaxUploadBytes + 1).ToArray(),
            truncated,
        })
        {
            Assert.Equal(ErrorCode.InvalidInput, Assert.Throws<VietstarException>(() => ImageProcessor.Process(bad)).Code);
        }
    }

    [Fact]
    public void formats_are_recognized_by_content_only()
    {
        Assert.Equal(MagickFormat.Png, ImageProcessor.Sniff(TestImages.Png(8, 8)));
        Assert.Equal(MagickFormat.Jpeg, ImageProcessor.Sniff([0xFF, 0xD8, 0xFF, 0xE0]));
        Assert.Equal(MagickFormat.WebP, ImageProcessor.Sniff("RIFF\0\0\0\0WEBPVP8 "u8));
        Assert.Null(ImageProcessor.Sniff("BM"u8));
        Assert.Null(ImageProcessor.Sniff("II*\0"u8));
        byte[] webp;
        using (var image = new MagickImage(new MagickColor(24, 61, 50), 640, 480))
        {
            webp = image.ToByteArray(MagickFormat.WebP);
        }
        var processed = ImageProcessor.Process(webp);
        Assert.Equal((640, 480), (processed.Width, processed.Height));
        // A TIFF is refused even though the decoder could read it.
        byte[] tiff;
        using (var image = new MagickImage(new MagickColor(24, 61, 50), 640, 480))
        {
            tiff = image.ToByteArray(MagickFormat.Tiff);
        }
        Assert.Equal(ErrorCode.InvalidInput, Assert.Throws<VietstarException>(() => ImageProcessor.Process(tiff)).Code);
    }

    [Theory]
    [InlineData(3200, 2400, 1600, 1200)] // decoded at the rendition's own size
    [InlineData(4033, 3025, 1600, 1200)]
    [InlineData(2400, 6400, 600, 1600)] // decoded at a quarter
    [InlineData(6400, 240, 1600, 60)] // still above the smallest side, which is that of the upload
    public void large_jpegs_look_as_if_decoded_in_full(int width, int height, int fittedWidth, int fittedHeight)
    {
        using var source = new MagickImage(TestImages.PhotoPng(width, height)) { Quality = 92 };
        var processed = ImageProcessor.Process(source.ToByteArray(MagickFormat.Jpeg));
        Assert.Equal((fittedWidth, fittedHeight), (processed.Width, processed.Height));
        source.FilterType = FilterType.Lanczos;
        source.Resize(new MagickGeometry(1600, 1600));
        using var display = new MagickImage(processed.Display);
        Assert.InRange(display.Compare(source, ErrorMetric.RootMeanSquared), 0, 0.01);
    }

    [Theory]
    [InlineData(6000, 4000, 1067)]
    [InlineData(8000, 6000, 1200)] // the legacy `media_peak` example's largest RGB source
    public async Task large_photographs_are_processed_within_bounds(int width, int height, int fittedHeight)
    {
        // A photograph-like upload under the 10 MiB limit.
        var source = TestImages.PhotoPng(width, height);
        if (source.Length > ImageProcessor.MaxUploadBytes)
        {
            using var image = new MagickImage(source);
            image.Quality = 92;
            source = image.ToByteArray(MagickFormat.Jpeg);
        }
        Assert.True(source.Length <= ImageProcessor.MaxUploadBytes, source.Length.ToString(global::System.Globalization.CultureInfo.InvariantCulture));
        ImageProcessor.Process(TestImages.Png(640, 480));
#pragma warning disable S1215 // The memory test measures from a collected baseline.
        GC.Collect();
#pragma warning restore S1215
        using var process = Process.GetCurrentProcess();
        process.Refresh();
        var baseline = process.WorkingSet64;
        var peak = baseline;
        using var sampling = new CancellationTokenSource();
        var sampler = Task.Run(async () =>
        {
            using var self = Process.GetCurrentProcess();
            while (!sampling.IsCancellationRequested)
            {
                self.Refresh();
                peak = Math.Max(peak, self.WorkingSet64);
                await Task.Delay(5, TestContext.Current.CancellationToken).ConfigureAwait(false);
            }
        }, TestContext.Current.CancellationToken);
        var started = Stopwatch.StartNew();
        var processed = ImageProcessor.Process(source);
        var elapsed = started.Elapsed;
        await sampling.CancelAsync();
        await sampler;
        Assert.Equal((1600, fittedHeight), (processed.Width, processed.Height));
        output.WriteLine(
            $"{width}x{height} ({source.Length / 1024} KiB {ImageProcessor.Sniff(source)}) -> 1600x{fittedHeight} JPEG + thumbnail in {elapsed.TotalMilliseconds:F0} ms; " +
            $"working set peak +{(peak - baseline) / (1024 * 1024)} MiB over a {baseline / (1024 * 1024)} MiB baseline");
        Assert.True(elapsed < TimeSpan.FromSeconds(30));
    }

    [Fact]
    public void revalidation_matches_the_rendition_tag_only()
    {
        const string Id = "0190A6B2-0000-7000-8000-000000000001";
        var tag = MediaEndpoints.ETag(Id, MediaVariant.Display);
        Assert.Equal("\"0190a6b2-0000-7000-8000-000000000001-display\"", tag);
        Assert.True(MediaEndpoints.MatchesETag(new StringValues("\"0190a6b2-0000-7000-8000-000000000001-display\""), tag));
        Assert.True(MediaEndpoints.MatchesETag(new StringValues("\"x\", W/\"0190a6b2-0000-7000-8000-000000000001-display\""), tag));
        Assert.True(MediaEndpoints.MatchesETag(new StringValues("*"), tag));
        Assert.False(MediaEndpoints.MatchesETag(new StringValues("\"0190a6b2-0000-7000-8000-000000000001-thumbnail\""), tag));
        Assert.False(MediaEndpoints.MatchesETag(StringValues.Empty, tag));
    }

    private static bool Contains(byte[] haystack, ReadOnlySpan<byte> needle) => haystack.AsSpan().IndexOf(needle) >= 0;

    [Fact]
    public void An_upload_is_read_where_it_lies_in_a_larger_buffer()
    {
        // The transport hands over the upload message's own buffer, in which the image is a slice (PERF-008).
        var source = TestImages.Png(2400, 1600);
        var message = new byte[source.Length + 64];
        Array.Fill(message, (byte)0xA5);
        source.CopyTo(message, 40);

        var whole = ImageProcessor.Process(source);
        var slice = ImageProcessor.Process(message.AsMemory(40, source.Length));

        Assert.Equal(whole.Display, slice.Display);
        Assert.Equal(whole.Thumbnail, slice.Thumbnail);
        Assert.Equal((whole.Width, whole.Height, whole.SourceBytes), (slice.Width, slice.Height, slice.SourceBytes));
        Assert.Equal(whole.SourceSha256, slice.SourceSha256);
        Assert.Equal(ErrorCode.InvalidInput, Assert.Throws<VietstarException>(() => ImageProcessor.Process(message.AsMemory(39, source.Length))).Code);
        Assert.Equal(ErrorCode.InvalidInput, Assert.Throws<VietstarException>(() => ImageProcessor.Process(ReadOnlyMemory<byte>.Empty)).Code);
    }
}
