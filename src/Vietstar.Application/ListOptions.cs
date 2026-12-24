using System.Security.Cryptography;
using System.Text;
using Vietstar.SharedKernel;

namespace Vietstar.Application;

/// <summary>
/// The order a caller asks a list for: one of the list's keys, with a leading <c>-</c> for descending. Every list adds
/// its row identifier as the last key, so pages never skip or repeat a row.
/// </summary>
public readonly record struct ListSort(string Key, bool Descending)
{
    /// <summary>Vietnamese text order, whatever the database's own collation is (it is <c>C.UTF-8</c>, where Đ follows Z).</summary>
    public const string TextCollation = "\"vi-x-icu\"";

    /// <summary>The order in <paramref name="text"/>, or null (the list's default) when it is empty; INVALID_INPUT for another key.</summary>
    public static ListSort? Parse(string? text, params ReadOnlySpan<string> keys)
    {
        if (string.IsNullOrEmpty(text))
        {
            return null;
        }
        var sort = text[0] == '-' ? new ListSort(text[1..], true) : new ListSort(text, false);
        return keys.Contains(sort.Key) ? sort : throw new VietstarException(ErrorCode.InvalidInput);
    }

    public override string ToString() => Descending ? "-" + Key : Key;

    /// <summary>The comparison that continues after a page's last row.</summary>
    public string After => Descending ? "<" : ">";

    public string Direction => Descending ? "DESC" : "ASC";

    /// <summary>
    /// A cursor scope of fixed length for a list whose filters may be long (page tokens are limited to 2048
    /// characters): the list's name and the SHA-256 of its filters.
    /// </summary>
    public static string ScopeOf(string list, CanonicalJson filters)
    {
        ArgumentNullException.ThrowIfNull(filters);
        return $"{list}|{Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(filters.ToString())))}";
    }
}

/// <summary>Who an audited action is recorded for, as the audit lists filter it.</summary>
public enum AuditActorKind
{
    Any,

    /// <summary>A user who still exists.</summary>
    User,

    /// <summary>No actor is recorded: the system acted.</summary>
    System,

    /// <summary>A recorded user who is no longer found.</summary>
    Unknown,
}

/// <summary>A free-text filter of a list: part of a text, case ignored.</summary>
public static class TextFilter
{
    public const int MaxChars = 100;

    /// <summary>Actions a keyword may name at once: more than either audit screen knows.</summary>
    public const int MaxActions = 100;

    /// <summary>The lower-case LIKE pattern of a text, or null when it is empty; INVALID_INPUT beyond 100 characters.</summary>
    public static string? Pattern(string? text)
    {
        var search = (text ?? string.Empty).Trim().ToLowerInvariant();
        if (search.EnumerateRunes().Count() > MaxChars)
        {
            throw new VietstarException(ErrorCode.InvalidInput);
        }
        return search.Length == 0 ? null : "%" + search.Replace("\\", "\\\\", StringComparison.Ordinal)
            .Replace("%", "\\%", StringComparison.Ordinal).Replace("_", "\\_", StringComparison.Ordinal) + "%";
    }

    /// <summary>The actions a keyword names, sorted; none without a keyword.</summary>
    public static string[] NamedActions(string? pattern, IReadOnlyList<string>? actions) =>
        pattern is null || actions is null ? [] : [.. actions.Distinct().Order(StringComparer.Ordinal)];

    /// <summary>The identifier a keyword is, when it is one.</summary>
    public static Guid? Identifier(string? text) => Guid.TryParseExact(text?.Trim(), "D", out var id) ? id : null;
}
