using System.Buffers.Text;
using System.Text.Json;
using System.Text.Json.Serialization;
using Vietstar.SharedKernel;

namespace Vietstar.Application;

/// <summary>A validated page size: 1 to the use case's maximum.</summary>
public readonly record struct PageSize
{
    public int Value { get; }

    private PageSize(int value) => Value = value;

    public static PageSize From(long value, int maximum) =>
        value >= 1 && value <= maximum ? new PageSize((int)value) : throw new VietstarException(ErrorCode.InvalidInput);

    /// <summary>One extra row tells whether another page exists.</summary>
    public int FetchLimit => Value + 1;
}

/// <summary>The position after the last row of a page: sort key plus a unique tie-breaker.</summary>
public sealed record KeysetCursor<TSortKey, TTieBreaker>(
    [property: JsonPropertyName("sort_key")] TSortKey SortKey,
    [property: JsonPropertyName("tie_breaker")] TTieBreaker TieBreaker);

/// <summary>
/// Opaque, versioned page tokens bound to the list's scope (sort, filters). Same JSON envelope as the legacy
/// implementation: <c>{"version":1,"scope":"…","cursor":{"sort_key":…,"tie_breaker":…}}</c>, base64url without
/// padding, at most 2048 characters.
/// </summary>
public static class KeysetCursor
{
    private const int Version = 1;
    private const int MaxLength = 2048;

    private static readonly JsonSerializerOptions Options = new()
    {
        UnmappedMemberHandling = JsonUnmappedMemberHandling.Disallow,
        RespectNullableAnnotations = true,
    };

    public static string Encode<TSortKey, TTieBreaker>(KeysetCursor<TSortKey, TTieBreaker> cursor, string scope)
    {
        ArgumentNullException.ThrowIfNull(cursor);
        if (string.IsNullOrEmpty(scope) || scope.Length > MaxLength)
        {
            throw new VietstarException(ErrorCode.InvalidInput);
        }
        var bytes = JsonSerializer.SerializeToUtf8Bytes(new Envelope<TSortKey, TTieBreaker>(Version, scope, cursor), Options);
        var token = Base64Url.EncodeToString(bytes);
        return token.Length <= MaxLength ? token : throw new VietstarException(ErrorCode.InvalidInput);
    }

    public static KeysetCursor<TSortKey, TTieBreaker> Decode<TSortKey, TTieBreaker>(string token, string expectedScope)
    {
        ArgumentNullException.ThrowIfNull(token);
        if (string.IsNullOrEmpty(expectedScope) || token.Length > MaxLength)
        {
            throw new VietstarException(ErrorCode.InvalidInput);
        }
        Envelope<TSortKey, TTieBreaker>? envelope;
        try
        {
            envelope = JsonSerializer.Deserialize<Envelope<TSortKey, TTieBreaker>>(Base64Url.DecodeFromChars(token), Options);
        }
        catch (Exception error) when (error is FormatException or JsonException or NotSupportedException)
        {
            throw new VietstarException(ErrorCode.InvalidInput, "Malformed page token.", error);
        }
        if (envelope is null || envelope.FormatVersion != Version || !string.Equals(envelope.Scope, expectedScope, StringComparison.Ordinal)
            || envelope.Cursor is null)
        {
            throw new VietstarException(ErrorCode.InvalidInput);
        }
        return envelope.Cursor;
    }

    private sealed record Envelope<TSortKey, TTieBreaker>(
        [property: JsonPropertyName("version")] int FormatVersion,
        [property: JsonPropertyName("scope")] string Scope,
        [property: JsonPropertyName("cursor")] KeysetCursor<TSortKey, TTieBreaker>? Cursor);
}

/// <summary>One page of rows and the cursor of the next page, if any.</summary>
public sealed record Page<TRow>(IReadOnlyList<TRow> Rows, string? NextPageToken);
