using Grpc.Core;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Http.Features;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Vietstar.SharedKernel;

namespace Vietstar.Transport.Grpc;

/// <summary>
/// Request admission before any message is buffered (legacy audit defect D1):
/// every gRPC method gets a body limit sized to its largest real message (256 KiB, the image upload 11 MiB, the public
/// lead form 8 KiB; gRPC-Web text bodies are base64 so the limit grows by 4/3); a declared Content-Length over the limit is
/// refused unread; an upload is authenticated (Origin, CSRF, session) before its body is read, and at most
/// four uploads run at once. At most 512 handlers run at once; more are refused with
/// RESOURCE_EXHAUSTED rather than queued.
/// </summary>
public sealed partial class AdmissionMiddleware(RequestDelegate next, ILogger<AdmissionMiddleware> logger) : IDisposable
{
    public const string UploadMethod = "/vietstar.catalog.v1.ProductService/UploadProductImage";
    public const int UploadMessageBytes = 11 * 1024 * 1024;
    public const int MaxConcurrentUploads = 4;
    public const int MaxRunningHandlers = 512;
    /// <summary>The website's anonymous lead form: a name, a number and a short note fit well within 8 KiB.</summary>
    public const string LeadMethod = "/vietstar.catalog.v1.PublicCatalogService/SubmitLead";
    public const int LeadMessageBytes = 8 * 1024;
    private const int FrameHeader = 5;
    internal const int DefaultBodyLimit = (256 * 1024) + FrameHeader;

    // Per pipeline (middleware is created once per application), not per process: hosts in one process do not share them.
    private readonly SemaphoreSlim _uploads = new(MaxConcurrentUploads, MaxConcurrentUploads);
    private readonly SemaphoreSlim _handlers = new(MaxRunningHandlers, MaxRunningHandlers);

    public void Dispose()
    {
        _uploads.Dispose();
        _handlers.Dispose();
    }

    public async Task InvokeAsync(HttpContext context)
    {
        ArgumentNullException.ThrowIfNull(context);
        if (!GrpcPaths.IsGrpc(context.Request.Path))
        {
            await next(context).ConfigureAwait(false);
            return;
        }
        var path = context.Request.Path.Value!;
        var upload = string.Equals(path, UploadMethod, StringComparison.Ordinal);
        var limit = BodyLimit(MessageLimit(path, upload), context.Request.ContentType);
        if (context.Request.ContentLength > limit)
        {
            await RefuseAsync(context, StatusCode.ResourceExhausted, "request message too large", "too_large").ConfigureAwait(false);
            return;
        }
        if (context.Features.Get<IHttpMaxRequestBodySizeFeature>() is { IsReadOnly: false } bodySize)
        {
            bodySize.MaxRequestBodySize = limit;
        }

        // Admission only tries to take a slot, never waits, and ignores the caller's cancellation: an abandoned
        // request's handler still runs and holds its slot until it finishes (TransportLayerTests).
        if (!await _handlers.WaitAsync(0, CancellationToken.None).ConfigureAwait(false))
        {
            await RefuseAsync(context, StatusCode.ResourceExhausted, "server busy; try again shortly", "busy").ConfigureAwait(false);
            return;
        }
        try
        {
            if (!upload)
            {
                await next(context).ConfigureAwait(false);
                return;
            }
            if (!HasCredential(context.Request.Headers))
            {
                await RefuseAsync(context, StatusCode.Unauthenticated, "sign in to upload", "no_credential").ConfigureAwait(false);
                return;
            }
            try
            {
                await context.RequestServices.GetRequiredService<CallerAuthenticator>()
                    .ResolveAsync(context, Csrf.Required, context.RequestAborted).ConfigureAwait(false);
            }
            catch (RpcException refused)
            {
                await RefuseAsync(context, refused.StatusCode, refused.Status.Detail, refused.Trailers.GetValue(GrpcErrors.ErrorCodeTrailer) ?? "refused").ConfigureAwait(false);
                return;
            }
            if (!await _uploads.WaitAsync(0, CancellationToken.None).ConfigureAwait(false))
            {
                await RefuseAsync(context, StatusCode.ResourceExhausted, "too many uploads in progress; try again shortly", "uploads_busy").ConfigureAwait(false);
                return;
            }
            try
            {
                await next(context).ConfigureAwait(false);
            }
            finally
            {
                _uploads.Release();
            }
        }
        finally
        {
            _handlers.Release();
        }
    }

    /// <summary>The largest message the method accepts, before framing.</summary>
    internal static int MessageLimit(string path, bool upload)
    {
        if (upload)
        {
            return UploadMessageBytes;
        }
        return string.Equals(path, LeadMethod, StringComparison.Ordinal) ? LeadMessageBytes : DefaultBodyLimit - FrameHeader;
    }

    internal static long BodyLimit(int messageLimit, string? contentType)
    {
        long frame = messageLimit + FrameHeader;
        return contentType is not null && contentType.StartsWith("application/grpc-web-text", StringComparison.Ordinal)
            ? (frame + 2) / 3 * 4
            : frame;
    }

    /// <summary>A session cookie is present: a cheap filter before the session lookup.</summary>
    internal static bool HasCredential(IHeaderDictionary headers) =>
        WebSecurity.CookieValues(headers, WebSecurity.SecureCookie).Any(static v => v.Length > 0)
        || WebSecurity.CookieValues(headers, WebSecurity.DevelopmentCookie).Any(static v => v.Length > 0);

    private Task RefuseAsync(HttpContext context, StatusCode code, string message, string reason)
    {
        LogRefused(logger, context.Request.Path.Value ?? string.Empty, reason);
        var errorCode = code switch
        {
            StatusCode.ResourceExhausted => ErrorCode.ResourceExhausted.Wire(),
            StatusCode.Unauthenticated => ErrorCode.Unauthenticated.Wire(),
            StatusCode.PermissionDenied => ErrorCode.PermissionDenied.Wire(),
            _ => null,
        };
        return GrpcReplies.WriteTrailersOnlyAsync(context, code, message, errorCode);
    }

    [LoggerMessage(Level = LogLevel.Debug, Message = "request to {Method} refused before decoding: {Reason}")]
    private static partial void LogRefused(ILogger logger, string method, string reason);
}
