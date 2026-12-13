using System.Diagnostics.CodeAnalysis;
using Vietstar.SharedKernel;

namespace Vietstar.Catalog.Domain;

/// <summary>Text rules shared by the catalog's value objects, identical to the legacy <c>text()</c>.</summary>
internal static class CatalogText
{
    /// <summary>
    /// Trims surrounding Unicode whitespace (multi-line values first turn CRLF into LF) and refuses control characters
    /// other than line feed and tab (multi-line only) and anything longer than <paramref name="max"/> characters
    /// (Unicode scalar values, as PostgreSQL's <c>char_length</c> counts).
    /// </summary>
    public static string Text(string raw, int max, bool multiline)
    {
        ArgumentNullException.ThrowIfNull(raw);
        var value = multiline ? raw.Replace("\r\n", "\n", StringComparison.Ordinal).Trim() : raw.Trim();
        foreach (var c in value)
        {
            if (char.IsControl(c) && !(multiline && c is '\n' or '\t'))
            {
                throw Invalid();
            }
        }
        return Length(value) > max ? throw Invalid() : value;
    }

    /// <summary>Unicode scalar values in <paramref name="value"/>, like Rust's <c>chars().count()</c>.</summary>
    public static int Length(string value)
    {
        var count = 0;
        foreach (var _ in value.EnumerateRunes())
        {
            count++;
        }
        return count;
    }

    [DoesNotReturn]
    public static T Fail<T>() => throw Invalid();

    public static VietstarException Invalid() => new(ErrorCode.InvalidInput);
}
