using FluentValidation;
using Mediator;
using Microsoft.EntityFrameworkCore;
using Vietstar.Application;
using Vietstar.Catalog.Persistence;
using Vietstar.Catalog.Views;
using Vietstar.Database;

namespace Vietstar.Catalog.Features.Sitemap;

/// <summary>How many products are published and which categories have at least one (sitemap index and pages).</summary>
public sealed record GetPublishedSummary : IAppQuery<PublishedSummary>
{
    static string IAppQuery<PublishedSummary>.Name => "catalog.sitemap.summary";
}

/// <summary>
/// One sitemap file of published products, zero-based, in a stable creation order so that pages do not shift as
/// products change. A file holds <see cref="PageSize"/> products, below the protocol's 50,000 URL limit.
/// </summary>
public sealed record GetPublishedIndex(int Page) : IAppQuery<IReadOnlyList<PublishedEntry>>
{
    public const int PageSize = 40_000;

    static string IAppQuery<IReadOnlyList<PublishedEntry>>.Name => "catalog.sitemap.index";
}

internal sealed class GetPublishedIndexValidator : AbstractValidator<GetPublishedIndex>
{
    public GetPublishedIndexValidator() => RuleFor(x => x.Page).GreaterThanOrEqualTo(0);
}

internal sealed class GetPublishedSummaryAuthorizer : AllowAnonymous<GetPublishedSummary>;

internal sealed class GetPublishedIndexAuthorizer : AllowAnonymous<GetPublishedIndex>;

internal sealed class GetPublishedSummaryHandler(DatabaseSession session) : IQueryHandler<GetPublishedSummary, PublishedSummary>
{
    public async ValueTask<PublishedSummary> Handle(GetPublishedSummary query, CancellationToken cancellationToken)
    {
        // Both reads run in the query's REPEATABLE READ snapshot, so they agree.
        var published = session.Db<CatalogDbContext>().Set<ProductRow>().Where(p => p.Status == "published");
        var count = await published.LongCountAsync(cancellationToken).ConfigureAwait(false);
        var categories = await published.Select(p => p.Category).Distinct().OrderBy(c => c)
            .ToArrayAsync(cancellationToken).ConfigureAwait(false);
        return new PublishedSummary(count, categories);
    }
}

internal sealed class GetPublishedIndexHandler(DatabaseSession session) : IQueryHandler<GetPublishedIndex, IReadOnlyList<PublishedEntry>>
{
    public async ValueTask<IReadOnlyList<PublishedEntry>> Handle(GetPublishedIndex query, CancellationToken cancellationToken)
    {
        var offset = (long)query.Page * GetPublishedIndex.PageSize;
        var rows = await session.Db<CatalogDbContext>().Set<ProductRow>().AsNoTracking()
            .Where(p => p.Status == "published")
            .OrderBy(p => p.Id)
            .Skip((int)Math.Min(offset, int.MaxValue))
            .Take(GetPublishedIndex.PageSize)
            .Select(p => new { p.Slug, p.UpdatedAt })
            .ToListAsync(cancellationToken).ConfigureAwait(false);
        return rows.Select(r => new PublishedEntry(r.Slug, r.UpdatedAt.ToUniversalTime())).ToList();
    }
}
