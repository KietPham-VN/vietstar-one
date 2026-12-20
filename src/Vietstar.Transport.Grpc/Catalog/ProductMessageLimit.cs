using System.Buffers;
using System.Buffers.Binary;
using Grpc.Core;
using Microsoft.AspNetCore.Http;
using Vietstar.SharedKernel;

namespace Vietstar.Transport.Grpc.Catalog;

/// <summary>
/// gRPC limits message size per service, but only <c>UploadProductImage</c> needs 11 MiB.
/// For every other <c>ProductService</c> method this refuses a message whose frame header declares more than the
/// 256 KiB default with "resource exhausted", before its body is read, as gRPC itself does for other services.
/// The public lead form gets the same answer above 8 KiB (<see cref="AdmissionMiddleware.LeadMessageBytes"/>): its
/// service's gRPC limit is the 256 KiB default, so without this a body over the admission limit sent without a
/// Content-Length (HTTP/2) would end in a reset rather than a status. The admission middleware's body limit stays
/// the backstop.
/// </summary>
internal sealed class ProductMessageLimit(RequestDelegate next)
{
    public const int MaxMessageBytes = 256 * 1024;
    private const string ServicePrefix = "/vietstar.catalog.v1.ProductService/";
    private const int FrameHeader = 5;

    public async Task InvokeAsync(HttpContext context)
    {
        var path = context.Request.Path.Value;
        var contentType = context.Request.ContentType;
        var limit = Limit(path);
        if (limit is null
            || contentType is null || contentType.StartsWith("application/grpc-web-text", StringComparison.Ordinal)
            || !contentType.StartsWith("application/grpc", StringComparison.Ordinal))
        {
            await next(context).ConfigureAwait(false);
            return;
        }
        var reader = context.Request.BodyReader;
        var result = await reader.ReadAtLeastAsync(FrameHeader, context.RequestAborted).ConfigureAwait(false);
        var buffer = result.Buffer;
        var declared = 0u;
        if (buffer.Length >= FrameHeader)
        {
            Span<byte> header = stackalloc byte[FrameHeader];
            buffer.Slice(0, FrameHeader).CopyTo(header);
            declared = BinaryPrimitives.ReadUInt32BigEndian(header[1..]);
        }
        // Nothing is consumed: gRPC reads the same bytes again.
        reader.AdvanceTo(buffer.Start);
        if (declared > limit)
        {
            await GrpcReplies.WriteTrailersOnlyAsync(
                context, StatusCode.ResourceExhausted, "request message too large", ErrorCode.ResourceExhausted.Wire()).ConfigureAwait(false);
            return;
        }
        await next(context).ConfigureAwait(false);
    }

    private static uint? Limit(string? path)
    {
        if (string.Equals(path, AdmissionMiddleware.LeadMethod, StringComparison.Ordinal))
        {
            return AdmissionMiddleware.LeadMessageBytes;
        }
        if (path is null || !path.StartsWith(ServicePrefix, StringComparison.Ordinal)
            || string.Equals(path, AdmissionMiddleware.UploadMethod, StringComparison.Ordinal))
        {
            return null;
        }
        return MaxMessageBytes;
    }
}
