using System.Globalization;
using Mediator;
using Vietstar.Application;
using Vietstar.Database;

namespace Vietstar.Catalog.Features.PublicRevision;

/// <summary>
/// A value that changes whenever anything the public website shows may have changed: the number of products, the sum
/// of their versions (every product command, image changes included, raises its product's version by one) and the
/// site settings' version. Rows are never deleted, so the value never returns to an earlier one. The web renderer
/// keys its page cache on it, so a cached page is never older than the last committed catalog change.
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
                   (SELECT COALESCE(max(version), 0) FROM catalog_site_settings)
            FROM catalog_products
            """);
        await using var reader = await command.ExecuteReaderAsync(cancellationToken).ConfigureAwait(false);
        await reader.ReadAsync(cancellationToken).ConfigureAwait(false);
        return string.Create(CultureInfo.InvariantCulture, $"{reader.GetInt64(0)}.{reader.GetInt64(1)}.{reader.GetInt64(2)}");
    }
}
