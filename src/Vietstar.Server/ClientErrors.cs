using System.Collections.Frozen;
using System.Diagnostics.Metrics;
using System.Text.Json;
using System.Text.RegularExpressions;
using System.Threading.RateLimiting;
using Vietstar.Transport.Grpc;

namespace Vietstar.Server;

/// <summary>
/// An unhandled error of the Angular application as the browser reports it: the error's class, its code, the route
/// pattern of the page and the positions in the build's own files. There is no field for free text.
/// </summary>
internal sealed record ClientErrorReport(string? Name, string? Code, string? Route, string?[]? Frames);

/// <summary>
/// Receives the browser's unhandled errors and writes each as one log line and one count. The endpoint is
/// anonymous (the website fails for visitors too), so it trusts nothing: only the site's own Origin, small bodies, a
/// fixed budget per minute for the whole server, and only values of a known shape. Whatever else a caller sends
/// is dropped, not cleaned, so the log line cannot hold what somebody typed. Nothing about the caller is recorded.
/// It works without the monitoring stack: the line goes to the server's own log.
/// </summary>
internal sealed partial class ClientErrors : IDisposable
{
    public const string Path = "/api/client-errors";
    internal const int MaxBodyBytes = 4 * 1024;
    internal const int PerMinute = 60;
    internal const int MaxFrames = 10;

    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);

    private readonly WebSecurity _web;
    private readonly ILogger<ClientErrors> _logger;
    private readonly Counter<long> _errors;
    private readonly FixedWindowRateLimiter _budget = new(new FixedWindowRateLimiterOptions { PermitLimit = PerMinute, Window = TimeSpan.FromMinutes(1) });

    public ClientErrors(WebSecurity web, IMeterFactory meters, ILogger<ClientErrors> logger)
    {
        _web = web;
        _logger = logger;
        // The factory owns the meter and disposes it with the host.
#pragma warning disable CA2000
        _errors = meters.Create("Vietstar.Server").CreateCounter<long>("vietstar.client.errors", "{error}", "Unhandled errors browsers reported.");
#pragma warning restore CA2000
    }

    public void Dispose() => _budget.Dispose();

    public async Task<IResult> HandleAsync(HttpContext context)
    {
        if (!_web.IsTrustedOrigin(context.Request.Headers.Origin))
        {
            return Results.StatusCode(StatusCodes.Status403Forbidden);
        }
        using var lease = _budget.AttemptAcquire();
        if (!lease.IsAcquired)
        {
            return Results.StatusCode(StatusCodes.Status429TooManyRequests);
        }
        ClientErrorReport? report;
        try
        {
            report = await ReadAsync(context).ConfigureAwait(false);
        }
        catch (JsonException)
        {
            return Results.BadRequest();
        }
        if (report is null)
        {
            return Results.BadRequest();
        }
        _errors.Add(1);
        LogClientError(
            report.Name is { } name && Names.Contains(name) ? name : "Other",
            report.Code is { } code && Code().IsMatch(code) ? code : "-",
            Route(report.Route),
            Frames(report.Frames));
        return Results.NoContent();
    }

    /// <summary>The report, or null when the body is missing or over the limit.</summary>
    private static async Task<ClientErrorReport?> ReadAsync(HttpContext context)
    {
        // Read to one byte past the limit, whatever length the request declares.
        var buffer = new byte[MaxBodyBytes + 1];
        var length = await context.Request.Body.ReadAtLeastAsync(buffer, buffer.Length, throwOnEndOfStream: false, context.RequestAborted).ConfigureAwait(false);
        return length is 0 or > MaxBodyBytes ? null : JsonSerializer.Deserialize<ClientErrorReport>(buffer.AsSpan(0, length), Json);
    }

    /// <summary>The route pattern; a segment that no route has (an identifier, a name, a new route) becomes <c>*</c>.</summary>
    internal static string Route(string? route)
    {
        var segments = (route ?? string.Empty).Split('/', 9, StringSplitOptions.RemoveEmptyEntries).Take(8);
        return "/" + string.Join('/', segments.Select(static s => RouteSegments.Contains(s) ? s : "*"));
    }

    private static string Frames(string?[]? frames)
    {
        var known = (frames ?? []).Where(static f => f is not null && Frame().IsMatch(f)).Take(MaxFrames).ToArray();
        return known.Length == 0 ? "-" : string.Join(' ', known);
    }

    private static readonly FrozenSet<string> Names = FrozenSet.ToFrozenSet(
    [
        "Error", "TypeError", "RangeError", "ReferenceError", "SyntaxError", "URIError", "EvalError", "AggregateError", "NonError",
        "AbortError", "DataCloneError", "InvalidStateError", "NetworkError", "NotAllowedError", "NotFoundError", "NotSupportedError",
        "QuotaExceededError", "SecurityError", "TimeoutError", "ConnectError", "HttpErrorResponse",
    ], StringComparer.Ordinal);

    // The words of the application's routes (apps/web/src/app: app.routes.ts, core/routing/staff-routes.ts, features/site/site.routes.ts).
    private static readonly FrozenSet<string> RouteSegments = FrozenSet.ToFrozenSet(
    [
        "**", ":branch", ":code", ":groupId", ":itemId", ":modifierId", ":productId", ":roleId", ":slug", ":userId", ":variantId",
        "admin", "audit", "branches", "contact", "dashboard", "figures", "ingredients", "items", "leads", "login", "menu",
        "modifier-groups", "modifiers", "new", "operations", "orders", "pos", "preparation", "products", "profile", "receive",
        "recipes", "roles", "sessions", "site", "stock", "users",
    ], StringComparer.Ordinal);

    // Angular's error numbers (NG0100) and the gRPC status of a failed call (RPC14).
    [GeneratedRegex(@"\A(?:NG0[0-9]{2,5}|RPC[0-9]{1,2})\z", RegexOptions.CultureInvariant)]
    private static partial Regex Code();

    // main-Q4FBSTRU.js:1:2345, the names the Angular build gives its files.
    [GeneratedRegex(@"\A(?:main|polyfills|chunk)-[A-Za-z0-9_-]{8}\.js:[0-9]{1,7}:[0-9]{1,7}\z", RegexOptions.CultureInvariant)]
    private static partial Regex Frame();

    [LoggerMessage(Level = LogLevel.Error, Message = "browser error {Name} code {Code} at {Page} frames {Frames}")]
    private partial void LogClientError(string name, string code, string page, string frames);
}
