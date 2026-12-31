using System.Globalization;
using Mediator;
using Vietstar.Application;
using Vietstar.Database;

namespace Vietstar.Catalog.Features.PublicRevision;

/// <summary>
/// A value that changes whenever anything the public website shows may have changed: the number of products that
/// have ever been published, the sum of their versions (every product command, image changes included, raises its
/// product's version by one), the site settings' version and the number of photographs of those products that have WebP
/// renditions, which <see cref="Media.WebpBackfill"/> raises without a command. A product that was never published is on no public
/// page, so work on a draft leaves the value, and the pages cached under it, alone. Rows are never deleted and
/// <c>published_at</c> is never cleared, so the value never returns to an earlier one. The web renderer keys its
/// page cache on it, so a cached page is never older than the last committed change to what it shows.
/// </summary>
public sealed record GetPublicRevision : IAppQuery<string>
{
    static string IAppQuery<string>.Name => "catalog.public.revision";
}

internal sealed class GetPublicRevisionAuthorizer : AllowAnonymous<GetPublicRevision>;

internal sealed class GetPublicRevisionHandler(DatabaseSession session) : IQueryHandler<GetPublicRevision, string>
{
    public async ValueTask<string> Handle(GetPublicRevision query, CancellationToken cancellationToken)
    {
        await using var command = session.Sql(
            """
            SELECT count(*), COALESCE(sum(version), 0)::bigint,
                   (SELECT COALESCE(max(version), 0) FROM catalog_site_settings),
                   (SELECT count(*) FROM catalog_product_images i JOIN catalog_products p ON p.id = i.product_id
                    WHERE i.has_webp AND p.published_at IS NOT NULL)
            FROM catalog_products WHERE published_at IS NOT NULL
            """);
        await using var reader = await command.ExecuteReaderAsync(cancellationToken).ConfigureAwait(false);
        await reader.ReadAsync(cancellationToken).ConfigureAwait(false);
        return string.Create(CultureInfo.InvariantCulture, $"{reader.GetInt64(0)}.{reader.GetInt64(1)}.{reader.GetInt64(2)}.{reader.GetInt64(3)}");
    }
}
