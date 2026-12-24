using System.Diagnostics.Metrics;
using System.Text.Json;
using System.Text.RegularExpressions;
using System.Threading.RateLimiting;
using Vietstar.Transport.Grpc;

namespace Vietstar.Server;

/// <summary>An unhandled error of the Angular application as the browser reports it.</summary>
internal sealed record ClientErrorReport(string? Name, string? Message, string? Stack, string? Path);

/// <summary>
/// Receives the browser's unhandled errors and writes each as one log line and one count. The endpoint is
/// anonymous (the website fails for visitors too), so it trusts nothing: only the site's own Origin, small bodies, a
/// fixed budget per minute for the whole server, and text cut to length with query strings, addresses, long
/// numbers and control characters removed. Nothing about the caller is recorded.
/// </summary>
internal sealed partial class ClientErrors : IDisposable
{
    public const string Path = "/api/client-errors";
    internal const int MaxBodyBytes = 16 * 1024;
    internal const int PerMinute = 60;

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
        LogClientError(Clean(report.Name, 100), Clean(report.Message, 500), Clean(report.Path, 200), Clean(report.Stack, 4000));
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

    internal static string Clean(string? value, int maximum)
    {
        if (string.IsNullOrWhiteSpace(value))
        {
            return "-";
        }
        var text = Query().Replace(value, string.Empty);
        text = Address().Replace(text, "[email]");
        text = LongNumber().Replace(text, "[number]");
        text = Control().Replace(text, " ").Trim();
        return text.Length <= maximum ? text : text[..maximum];
    }

    // Everything after ? or # of an address, up to the :line:column a stack frame ends with.
    [GeneratedRegex(@"(?<=[\w/])[?#][^\s:)""']+", RegexOptions.CultureInvariant)]
    private static partial Regex Query();

    [GeneratedRegex(@"[^\s@<>""'(]{1,64}@[^\s@<>""')]{1,255}", RegexOptions.CultureInvariant)]
    private static partial Regex Address();

    // Telephone, card and identity numbers, with the separators people write in them.
    [GeneratedRegex(@"(?<![\w-])\+?\d(?:[ .-]?\d){8,}(?![\w-])", RegexOptions.CultureInvariant)]
    private static partial Regex LongNumber();

    [GeneratedRegex(@"[\p{C}\p{Zl}\p{Zp}]+", RegexOptions.CultureInvariant)]
    private static partial Regex Control();

    [LoggerMessage(Level = LogLevel.Error, Message = "browser error {Name}: {ErrorMessage} at {Page} stack {Stack}")]
    private partial void LogClientError(string name, string errorMessage, string page, string stack);
}
