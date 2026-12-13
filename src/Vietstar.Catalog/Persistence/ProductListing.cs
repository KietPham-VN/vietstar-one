using System.Text;
using NpgsqlTypes;
using Vietstar.Application;
using Vietstar.Catalog.Domain;
using Vietstar.Catalog.Views;
using Vietstar.Database;
using Vietstar.SharedKernel;

namespace Vietstar.Catalog.Persistence;

/// <summary>
/// Product lists (legacy <c>queries.rs</c>): newest first by a sort key with the ID as tie-breaker, keyset pages,
/// category/condition/status filters and accent-insensitive word search. Searching and listing are separate
/// statements, so a cached generic plan for plain listing never hides the trigram index from searches; search
/// patterns are normalized by the same SQL function that builds <c>search_text</c>.
/// </summary>
internal static class ProductListing
{
    public const int MaxPageSize = 60;
    public const int MaxQueryChars = 100;

    /// <summary>Search words beyond this are ignored.</summary>
    public const int MaxSearchWords = 8;

    private const string Select =
        """
        SELECT p.id, p.slug, p.name, p.brand, p.model, p.category, p.condition, p.summary,
               p.price_vnd, p.status, p.published_at, p.version, p.updated_at,
               (SELECT count(*) FROM catalog_product_images i WHERE i.product_id = p.id) AS image_count,
               c.id AS cover_id, c.alt_text AS cover_alt, c.width AS cover_width, c.height AS cover_height
        FROM catalog_products p
        LEFT JOIN LATERAL (SELECT id, alt_text, width, height FROM catalog_product_images
            WHERE product_id = p.id ORDER BY position LIMIT 1) c ON TRUE
        WHERE ($1::text IS NULL OR p.status = $1)
          AND ($2::text IS NULL OR p.category = $2)
          AND ($3::text IS NULL OR p.condition = $3)
          AND
        """;

    private const string SearchClause =
        " p.search_text LIKE catalog_search_normalize($5::text)"
        + " AND p.search_text LIKE ALL (SELECT catalog_search_normalize(t) FROM unnest($4::text[]) AS t)";

    private const string ListClause = " $4::text[] IS NULL AND $5::text IS NULL";

    public static readonly string PublicSearch = Build("p.published_at", SearchClause);
    public static readonly string PublicList = Build("p.published_at", ListClause);
    public static readonly string StaffSearch = Build("p.updated_at", SearchClause);
    public static readonly string StaffList = Build("p.updated_at", ListClause);

    private static string Build(string sort, string filter) =>
        Select + filter + " AND ($6::timestamptz IS NULL OR (" + sort + ", p.id) < ($6, $7)) ORDER BY " + sort + " DESC, p.id DESC LIMIT $8";

    /// <summary>The search text is trimmed; over 100 characters or containing control characters is invalid.</summary>
    public static bool IsValidQuery(string? query)
    {
        if (query is null)
        {
            return false;
        }
        var trimmed = query.Trim();
        return CatalogTextLength(trimmed) <= MaxQueryChars && !trimmed.Any(char.IsControl);
    }

    /// <summary>One LIKE pattern per whitespace-separated word, at most eight; every word must match.</summary>
    public static IReadOnlyList<string> Patterns(string query) =>
        query.Trim().Split((char[]?)null, StringSplitOptions.RemoveEmptyEntries).Take(MaxSearchWords).Select(LikePattern).ToList();

    /// <summary><c>%word%</c> with LIKE wildcards escaped (backslash is LIKE's default escape).</summary>
    public static string LikePattern(string word)
    {
        var pattern = new StringBuilder(word.Length + 2).Append('%');
        foreach (var c in word)
        {
            if (c is '\\' or '%' or '_')
            {
                pattern.Append('\\');
            }
            pattern.Append(c);
        }
        return pattern.Append('%').ToString();
    }

    /// <summary>The longest word is the most selective one for the trigram index (the last of equals, like Rust's <c>max_by_key</c>).</summary>
    public static string? Anchor(IReadOnlyList<string> patterns)
    {
        string? anchor = null;
        var longest = -1;
        foreach (var pattern in patterns)
        {
            var length = CatalogTextLength(pattern);
            if (length >= longest)
            {
                longest = length;
                anchor = pattern;
            }
        }
        return anchor;
    }

    public static async Task<ProductPage> ListAsync(
        DatabaseSession session, ListFilter filter, bool publishedOnly, int pageSize, string? pageToken, CancellationToken cancellationToken)
    {
        var size = PageSize.From(pageSize, MaxPageSize);
        var query = filter.Search.Trim();
        var scope = publishedOnly
            ? $"catalog-public-v1|{filter.Category?.Code()}|{filter.Condition?.Code()}|{query}"
            : $"catalog-staff-v1|{filter.Status?.Code()}|{filter.Category?.Code()}|{filter.Condition?.Code()}|{query}";
        var after = string.IsNullOrEmpty(pageToken) ? null : KeysetCursor.Decode<DateTimeOffset, Guid>(pageToken, scope);
        var status = publishedOnly ? ProductStatus.Published.Code() : filter.Status?.Code();
        var patterns = Patterns(query);
        var searching = patterns.Count > 0;
        var sql = (publishedOnly, searching) switch
        {
            (true, true) => PublicSearch,
            (true, false) => PublicList,
            (false, true) => StaffSearch,
            (false, false) => StaffList,
        };
        await using var command = session.Sql(sql);
        command.Parameters.Add(ProductStore.Typed(NpgsqlDbType.Text, status));
        command.Parameters.Add(ProductStore.Typed(NpgsqlDbType.Text, filter.Category?.Code()));
        command.Parameters.Add(ProductStore.Typed(NpgsqlDbType.Text, filter.Condition?.Code()));
        command.Parameters.Add(ProductStore.Typed(NpgsqlDbType.Array | NpgsqlDbType.Text, searching ? patterns.ToArray() : null));
        command.Parameters.Add(ProductStore.Typed(NpgsqlDbType.Text, Anchor(patterns)));
        command.Parameters.Add(ProductStore.Typed(NpgsqlDbType.TimestampTz, after?.SortKey.ToUniversalTime()));
        command.Parameters.Add(ProductStore.Typed(NpgsqlDbType.Uuid, after?.TieBreaker));
        command.Parameters.Add(ProductStore.Typed(NpgsqlDbType.Bigint, (long)size.FetchLimit));
        var rows = new List<ProductSummary>(size.FetchLimit);
        await using (var reader = await command.ExecuteReaderAsync(cancellationToken).ConfigureAwait(false))
        {
            while (await reader.ReadAsync(cancellationToken).ConfigureAwait(false))
            {
                ImageView? cover = reader.IsDBNull(14) || reader.IsDBNull(15) || reader.IsDBNull(16) || reader.IsDBNull(17)
                    ? null
                    : new ImageView(reader.GetGuid(14), 0, reader.GetString(15), reader.GetInt32(16), reader.GetInt32(17));
                rows.Add(new ProductSummary(
                    reader.GetGuid(0),
                    reader.GetString(1),
                    reader.GetString(2),
                    reader.GetString(3),
                    reader.GetString(4),
                    CatalogCodes.StoredCategory(reader.GetString(5)),
                    CatalogCodes.StoredCondition(reader.GetString(6)),
                    reader.GetString(7),
                    reader.IsDBNull(8) ? null : reader.GetInt64(8),
                    CatalogCodes.StoredStatus(reader.GetString(9)),
                    reader.IsDBNull(10) ? null : reader.GetFieldValue<DateTimeOffset>(10),
                    reader.GetInt64(11),
                    reader.GetFieldValue<DateTimeOffset>(12),
                    cover,
                    reader.GetInt64(13)));
            }
        }
        var hasMore = rows.Count > size.Value;
        if (hasMore)
        {
            rows.RemoveRange(size.Value, rows.Count - size.Value);
        }
        string? next = null;
        if (hasMore && rows.Count > 0)
        {
            var last = rows[^1];
            var sortKey = publishedOnly ? last.PublishedAt ?? throw new VietstarException(ErrorCode.Internal) : last.UpdatedAt;
            next = KeysetCursor.Encode(new KeysetCursor<DateTimeOffset, Guid>(sortKey, last.Id), scope);
        }
        return new ProductPage(rows, next);
    }

    private static int CatalogTextLength(string value) => Domain.CatalogText.Length(value);
}

/// <summary>Parsed list filters. Public lists ignore <see cref="Status"/> and always show published products.</summary>
internal sealed record ListFilter(ProductStatus? Status, Category? Category, Condition? Condition, string Search);
