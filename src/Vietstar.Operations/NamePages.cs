using Vietstar.Application;
using Vietstar.SharedKernel;

namespace Vietstar.Operations;

/// <summary>
/// Keyset pages of an operations list in (name, id) order, the order of its table: 1 to 200 rows, 50 when the caller
/// sends no size, and a token bound to the list and its filters (its scope), so that a token is
/// refused by another list or with other filters. The sort and the row comparison (name, id) &gt; (…) both run in
/// PostgreSQL, under the column's collation.
/// </summary>
internal static class NamePages
{
    public const int DefaultSize = 50;
    public const int MaxSize = 200;

    public static PageSize Size(int requested) => PageSize.From(requested == 0 ? DefaultSize : requested, MaxSize);

    public static KeysetCursor<string, Guid>? After(string? token, string scope) =>
        string.IsNullOrEmpty(token) ? null : KeysetCursor.Decode<string, Guid>(token, scope);

    /// <summary>Whether the size and the token are valid for the list, for its validator.</summary>
    public static bool Valid(int size, string? token, string scope)
    {
        try
        {
            _ = Size(size);
            _ = After(token, scope);
            return true;
        }
        catch (VietstarException error) when (error.Code == ErrorCode.InvalidInput)
        {
            return false;
        }
    }

    /// <summary>
    /// The page from rows read with <see cref="PageSize.FetchLimit"/>: the extra row, when there is one, only tells
    /// that another page follows, whose token is the position of the page's last row.
    /// </summary>
    public static Page<TView> Of<TRow, TView>(
        IReadOnlyList<TRow> rows, PageSize size, Func<TRow, string> name, Func<TRow, Guid> id, string scope, Func<TRow, TView> view)
    {
        ArgumentNullException.ThrowIfNull(rows);
        ArgumentNullException.ThrowIfNull(name);
        ArgumentNullException.ThrowIfNull(id);
        ArgumentNullException.ThrowIfNull(view);
        if (rows.Count <= size.Value)
        {
            return new Page<TView>([.. rows.Select(view)], null);
        }
        var page = rows.Take(size.Value).ToList();
        var last = page[^1];
        return new Page<TView>([.. page.Select(view)], KeysetCursor.Encode(new KeysetCursor<string, Guid>(name(last), id(last)), scope));
    }
}
