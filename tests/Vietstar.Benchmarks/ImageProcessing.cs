using BenchmarkDotNet.Attributes;
using ImageMagick;
using Vietstar.Catalog.Media;
using Vietstar.Catalog.Tests.Support;

namespace Vietstar.Benchmarks;

/// <summary>One product photograph from upload to its two stored renditions: the most expensive call the server makes.</summary>
[MemoryDiagnoser]
public class ImageProcessing
{
    private byte[] _phonePhoto = [];
    private byte[] _screenshot = [];

    [GlobalSetup]
    public void Create()
    {
        // 12 megapixels, what a phone's camera sends.
        using var photo = new MagickImage(TestImages.PhotoPng(4032, 3024)) { Quality = 92 };
        _phonePhoto = photo.ToByteArray(MagickFormat.Jpeg);
        _screenshot = TestImages.PhotoPng(1920, 1080);
    }

    [Benchmark]
    public ProcessedImage PhonePhotoJpeg() => ImageProcessor.Process(_phonePhoto);

    [Benchmark]
    public ProcessedImage ScreenshotPng() => ImageProcessor.Process(_screenshot);
}
