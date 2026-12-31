using Mediator;
using Microsoft.Extensions.Primitives;
using Vietstar.Application;
using Vietstar.Catalog.Domain;
using Vietstar.Catalog.Features.GetMediaAccess;
using Vietstar.Catalog.Media;
using Vietstar.SharedKernel;
using Vietstar.Transport.Grpc;

namespace Vietstar.Server.Catalog;

/// <summary>
/// Product photographs over plain HTTP (legacy <c>media.rs</c>). Renditions of published products are public;
/// others need a browser session that may read the catalog and are never stored. Unknown and hidden images look
/// the same. A rendition's bytes never change for its image ID, so a strong ETag lets caches keep public copies,
/// but they must revalidate (<c>no-cache</c>) on every use: the status check runs each time, and an unpublished
/// product's photographs stop being served at once.
/// </summary>
public static partial class MediaEndpoints
{
    public const string Route = "/media/catalog/{image}/{variant}";

    internal static void Map(IEndpointRouteBuilder endpoints) => endpoints.MapGet(Route, ServeAsync);

    private static async Task ServeAsync(HttpContext http, string image, string variant)
    {
        var response = http.Response;
        if (!MediaVariants.TryParse(variant, out var parsed))
        {
            response.StatusCode = StatusCodes.Status404NotFound;
            return;
        }
        MediaAccess? access;
        try
        {
            access = await AccessAsync(http, image, parsed).ConfigureAwait(false);
        }
        catch (Exception error) when (IsFailure(error, http))
        {
            NotStored(response, StatusCodes.Status503ServiceUnavailable);
            return;
        }
        if (access is null)
        {
            NotStored(response, StatusCodes.Status404NotFound);
            return;
        }
        var headers = response.Headers;
        headers.XContentTypeOptions = "nosniff";
        headers.ContentSecurityPolicy = "default-src 'none'; sandbox";
        if (access.Public)
        {
            var tag = ETag(image, parsed);
            headers.CacheControl = "public, no-cache";
            headers.ETag = tag;
            // Revalidation is answered from the database check alone (legacy audit defect D8).
            if (MatchesETag(http.Request.Headers.IfNoneMatch, tag))
            {
                response.StatusCode = StatusCodes.Status304NotModified;
                return;
            }
        }
        else
        {
            headers.CacheControl = "private, no-store";
            headers.Vary = "Cookie";
        }
        byte[]? bytes;
        try
        {
            bytes = await http.RequestServices.GetRequiredService<IMediaStore>().GetAsync(access.Key, http.RequestAborted).ConfigureAwait(false);
        }
        catch (Exception error) when (IsFailure(error, http))
        {
            Reset(response);
            NotStored(response, StatusCodes.Status503ServiceUnavailable);
            return;
        }
        if (bytes is null)
        {
            Reset(response);
            NotStored(response, StatusCodes.Status404NotFound);
            return;
        }
        response.StatusCode = StatusCodes.Status200OK;
        response.ContentType = parsed.ContentType();
        response.ContentLength = bytes.Length;
        await response.Body.WriteAsync(bytes, http.RequestAborted).ConfigureAwait(false);
    }

    /// <summary>
    /// Published renditions need no session: the first check runs as an anonymous visitor in its own scope. Only
    /// when a rendition is not public is the browser session looked up and the check repeated with it.
    /// </summary>
    private static async Task<MediaAccess?> AccessAsync(HttpContext http, string image, MediaVariant variant)
    {
        if (!CatalogIds.TryParse(image, out var id))
        {
            return null;
        }
        var query = new GetMediaAccess(id, variant);
        await using (var scope = http.RequestServices.GetRequiredService<IServiceScopeFactory>().CreateAsyncScope())
        {
            scope.ServiceProvider.GetRequiredService<RequestContext>()
                .Set(new OperationContext(RequestId.Generate(), CorrelationId.Generate(), null, Actor.Anonymous));
            var anonymous = await scope.ServiceProvider.GetRequiredService<ISender>().Send(query, http.RequestAborted).ConfigureAwait(false);
            if (anonymous is not null)
            {
                return anonymous;
            }
        }
        var context = await http.RequestServices.GetRequiredService<CallerAuthenticator>().BrowserContextAsync(http).ConfigureAwait(false);
        if (context is null)
        {
            return null;
        }
        return await http.RequestServices.GetRequiredService<ISender>().Send(query, http.RequestAborted).ConfigureAwait(false);
    }

    /// <summary><c>"{image lowercased}-{variant}"</c>; image IDs are validated before any object is returned.</summary>
    public static string ETag(string image, MediaVariant variant)
    {
        ArgumentNullException.ThrowIfNull(image);
        return $"\"{image.ToLowerInvariant()}-{variant.Code()}\"";
    }

    /// <summary><c>If-None-Match</c> with the current tag, <c>W/</c> prefixed or not, or <c>*</c>.</summary>
    public static bool MatchesETag(StringValues ifNoneMatch, string tag) =>
        ifNoneMatch.OfType<string>()
            .SelectMany(static value => value.Split(','))
            .Select(static candidate => candidate.Trim())
            .Any(candidate => candidate == "*" || TrimWeak(candidate) == tag);

    /// <summary>Rust's <c>trim_start_matches("W/")</c>: every leading <c>W/</c>.</summary>
    private static string TrimWeak(string candidate)
    {
        while (candidate.StartsWith("W/", StringComparison.Ordinal))
        {
            candidate = candidate[2..];
        }
        return candidate;
    }

    /// <summary>Any failure but the client going away is "unavailable" (the legacy server answered every error with 503).</summary>
    /// <summary>True (and logged) for a failure answered with 503; false when the client went away.</summary>
    internal static bool IsFailure(Exception error, HttpContext http)
    {
        if (error is OperationCanceledException && http.RequestAborted.IsCancellationRequested)
        {
            return false;
        }
        LogUnavailable(http.RequestServices.GetRequiredService<ILoggerFactory>().CreateLogger(typeof(MediaEndpoints).FullName!), error, http.Request.Path);
        return true;
    }

    [LoggerMessage(Level = LogLevel.Warning, Message = "public request {Path} answered 503")]
    private static partial void LogUnavailable(ILogger logger, Exception error, string path);

    private static void Reset(HttpResponse response) => response.Headers.Clear();

    private static void NotStored(HttpResponse response, int status)
    {
        response.StatusCode = status;
        response.Headers.CacheControl = "no-store";
    }
}
