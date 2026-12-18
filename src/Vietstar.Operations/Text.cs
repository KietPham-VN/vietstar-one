namespace Vietstar.Operations;

/// <summary>Input rules for free text entered by staff.</summary>
internal static class Text
{
    /// <summary>Not blank, and at most <paramref name="max"/> characters once trimmed.</summary>
    public static bool Fits(string? value, int max) => value is not null && value.Trim().Length is > 0 and var length && length <= max;

    /// <summary>Absent, or at most <paramref name="max"/> characters once trimmed.</summary>
    public static bool FitsOptional(string? value, int max) => value is null || value.Trim().Length <= max;

    /// <summary>The trimmed value, or null when blank.</summary>
    public static string? Optional(string? value) => string.IsNullOrWhiteSpace(value) ? null : value.Trim();
}
