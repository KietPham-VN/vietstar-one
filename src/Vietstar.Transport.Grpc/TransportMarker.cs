using Microsoft.AspNetCore.Http;

namespace Vietstar.Transport.Grpc;

/// <summary>Which wire protocol carried a request, recorded before gRPC-Web is translated.</summary>
public enum TransportKind
{
    Web,
    Native,
}

public sealed class TransportFeature(TransportKind kind)
{
    public TransportKind Kind { get; } = kind;
}

/// <summary>
/// Runs before gRPC-Web translation on every gRPC path: classifies the request as gRPC-Web
/// (<c>application/grpc-web*</c>) or native (<c>application/grpc[+codec|;params]</c>), answers anything else with
/// HTTP 415, and refuses native gRPC carrying browser headers (Origin, cross-context Sec-Fetch-Site), which only
/// a forged or relayed browser request would send to the transport that accepts bearer tokens.
/// </summary>
public sealed class TransportMarkerMiddleware(RequestDelegate next)
{
    public Task InvokeAsync(HttpContext context)
    {
        ArgumentNullException.ThrowIfNull(context);
        if (!GrpcPaths.IsGrpc(context.Request.Path))
        {
            return next(context);
        }
        var contentType = context.Request.ContentType ?? string.Empty;
        if (contentType.StartsWith("application/grpc-web", StringComparison.Ordinal))
        {
            context.Features.Set(new TransportFeature(TransportKind.Web));
            return next(context);
        }
        var native = contentType.StartsWith("application/grpc", StringComparison.Ordinal)
            && (contentType.Length == "application/grpc".Length || contentType["application/grpc".Length] is '+' or ';');
        if (!native)
        {
            context.Response.StatusCode = StatusCodes.Status415UnsupportedMediaType;
            return Task.CompletedTask;
        }
        var crossContext = context.Request.Headers["sec-fetch-site"].Any(static v => v != "none");
        if (context.Request.Headers.ContainsKey("origin") || crossContext)
        {
            return GrpcReplies.WriteTrailersOnlyAsync(context, global::Grpc.Core.StatusCode.PermissionDenied, "browser requests must use gRPC-Web", null);
        }
        context.Features.Set(new TransportFeature(TransportKind.Native));
        return next(context);
    }
}

internal static class GrpcPaths
{
    /// <summary>gRPC methods are <c>/package.Service/Method</c>; every Vietstar and gRPC infrastructure package qualifies.</summary>
    public static bool IsGrpc(PathString path) =>
        path.Value is { Length: > 1 } value && value.IndexOf('/', 1, StringComparison.Ordinal) > 0
        && (value.StartsWith("/vietstar.", StringComparison.Ordinal) || value.StartsWith("/grpc.", StringComparison.Ordinal));
}

internal static class GrpcReplies
{
    /// <summary>A trailers-only gRPC response in the caller's content type, so gRPC-Web clients read the status from headers.</summary>
    public static Task WriteTrailersOnlyAsync(HttpContext context, global::Grpc.Core.StatusCode code, string message, string? errorCode)
    {
        var response = context.Response;
        response.StatusCode = StatusCodes.Status200OK;
        var contentType = context.Request.ContentType;
        response.ContentType = contentType is not null && contentType.StartsWith("application/grpc", StringComparison.Ordinal)
            ? contentType : "application/grpc";
        response.Headers["grpc-status"] = ((int)code).ToString(global::System.Globalization.CultureInfo.InvariantCulture);
        response.Headers["grpc-message"] = Uri.EscapeDataString(message);
        if (errorCode is not null)
        {
            response.Headers["vietstar-error-code"] = errorCode;
        }
        return Task.CompletedTask;
    }
}
