using System.Buffers.Binary;
using System.IO.Compression;
using System.Text;

namespace Vietstar.Catalog.Tests.Support;

/// <summary>
/// Test images written directly (no image library), so that a decompression bomb can be produced without decoding
/// it and the processor's process-wide limits never affect fixture generation.
/// </summary>
public static class TestImages
{
    /// <summary>A solid RGB PNG (the legacy fixture: 640 × 480, colour 24/61/50).</summary>
    public static byte[] Png(int width = 640, int height = 480, byte r = 24, byte g = 61, byte b = 50) =>
        Encode(width, height, alpha: false, (row, _) =>
        {
            for (var x = 0; x < width; x++)
            {
                row[(x * 3) + 0] = r;
                row[(x * 3) + 1] = g;
                row[(x * 3) + 2] = b;
            }
        });

    /// <summary>A fully transparent RGBA PNG whose colour channels are 24/61/50 (the legacy media fixture).</summary>
    public static byte[] TransparentPng(int width, int height) =>
        Encode(width, height, alpha: true, (row, _) =>
        {
            for (var x = 0; x < width; x++)
            {
                row[(x * 4) + 0] = 24;
                row[(x * 4) + 1] = 61;
                row[(x * 4) + 2] = 50;
                row[(x * 4) + 3] = 0;
            }
        });

    /// <summary>A black RGB PNG, e.g. 8000 × 8000: 64 megapixels in a few hundred KiB.</summary>
    public static byte[] BlackPng(int width, int height) => Encode(width, height, alpha: false, static (_, _) => { });

    /// <summary>
    /// A photograph-like RGB PNG (smooth gradients plus deterministic noise) that compresses like a camera image,
    /// for timing the pipeline on large uploads.
    /// </summary>
    public static byte[] PhotoPng(int width, int height)
    {
        var seed = 2463534242u;
        return Encode(width, height, alpha: false, (row, y) =>
        {
            for (var x = 0; x < width; x++)
            {
                seed ^= seed << 13;
                seed ^= seed >> 17;
                seed ^= seed << 5;
                var noise = (int)(seed % 9) - 4;
                row[(x * 3) + 0] = Clamp((x * 255 / width) + noise);
                row[(x * 3) + 1] = Clamp((y * 255 / height) + noise);
                row[(x * 3) + 2] = Clamp(128 + (int)(60 * Math.Sin((x + y) / 90.0)) + noise);
            }
        });
    }

    /// <summary>Inserts an APP1 segment right after the JPEG SOI marker (the legacy camera-metadata fixture).</summary>
    public static byte[] WithApp1(byte[] jpeg, byte[] payload)
    {
        ArgumentNullException.ThrowIfNull(jpeg);
        ArgumentNullException.ThrowIfNull(payload);
        var length = checked((ushort)(payload.Length + 2));
        var tagged = new List<byte>(jpeg.Length + payload.Length + 4);
        tagged.AddRange(jpeg.AsSpan(0, 2));
        tagged.AddRange([0xFF, 0xE1, (byte)(length >> 8), (byte)length]);
        tagged.AddRange(payload);
        tagged.AddRange(jpeg.AsSpan(2));
        return [.. tagged];
    }

    private static byte Clamp(int value) => (byte)Math.Clamp(value, 0, 255);

    private static byte[] Encode(int width, int height, bool alpha, Action<byte[], int> fill)
    {
        var channels = alpha ? 4 : 3;
        using var output = new MemoryStream();
        output.Write([0x89, (byte)'P', (byte)'N', (byte)'G', 0x0D, 0x0A, 0x1A, 0x0A]);
        var header = new byte[13];
        BinaryPrimitives.WriteInt32BigEndian(header, width);
        BinaryPrimitives.WriteInt32BigEndian(header.AsSpan(4), height);
        header[8] = 8;
        header[9] = (byte)(alpha ? 6 : 2);
        Chunk(output, "IHDR", header);
        using (var compressed = new MemoryStream())
        {
            using (var zlib = new ZLibStream(compressed, CompressionLevel.Fastest, leaveOpen: true))
            {
                var row = new byte[width * channels];
                for (var y = 0; y < height; y++)
                {
                    fill(row, y);
                    zlib.WriteByte(0);
                    zlib.Write(row);
                }
            }
            Chunk(output, "IDAT", compressed.ToArray());
        }
        Chunk(output, "IEND", []);
        return output.ToArray();
    }

    private static void Chunk(Stream output, string type, byte[] data)
    {
        Span<byte> length = stackalloc byte[4];
        BinaryPrimitives.WriteInt32BigEndian(length, data.Length);
        output.Write(length);
        var typeBytes = Encoding.ASCII.GetBytes(type);
        output.Write(typeBytes);
        output.Write(data);
        var crc = Crc32.Compute(typeBytes, data);
        Span<byte> crcBytes = stackalloc byte[4];
        BinaryPrimitives.WriteUInt32BigEndian(crcBytes, crc);
        output.Write(crcBytes);
    }

    private static class Crc32
    {
        private static readonly uint[] Table = Build();

        public static uint Compute(byte[] first, byte[] second)
        {
            var crc = 0xFFFFFFFFu;
            foreach (var b in first)
            {
                crc = Table[(crc ^ b) & 0xFF] ^ (crc >> 8);
            }
            foreach (var b in second)
            {
                crc = Table[(crc ^ b) & 0xFF] ^ (crc >> 8);
            }
            return crc ^ 0xFFFFFFFFu;
        }

        private static uint[] Build()
        {
            var table = new uint[256];
            for (uint n = 0; n < 256; n++)
            {
                var c = n;
                for (var k = 0; k < 8; k++)
                {
                    c = (c & 1) != 0 ? 0xEDB88320u ^ (c >> 1) : c >> 1;
                }
                table[n] = c;
            }
            return table;
        }
    }
}
