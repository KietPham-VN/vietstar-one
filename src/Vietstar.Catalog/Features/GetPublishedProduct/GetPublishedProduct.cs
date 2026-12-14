using Mediator;
using Vietstar.Application;
using Vietstar.Catalog.Persistence;
using Vietstar.Catalog.Views;
using Vietstar.Database;
using Vietstar.SharedKernel;

namespace Vietstar.Catalog.Features.GetPublishedProduct;

/// <summary>A published product by its slug (trimmed). Drafts and archived products are not found. Public.</summary>
public sealed record GetPublishedProduct(string Slug) : IAppQuery<ProductView>
{
    static string IAppQuery<ProductView>.Name => "catalog.product.get_published";
}

internal sealed class GetPublishedProductAuthorizer : AllowAnonymous<GetPublishedProduct>;

internal sealed class GetPublishedProductHandler(DatabaseSession session) : IQueryHandler<GetPublishedProduct, ProductView>
{
    public async ValueTask<ProductView> Handle(GetPublishedProduct query, CancellationToken cancellationToken) =>
        await ProductStore.LoadPublishedAsync(session, (query.Slug ?? string.Empty).Trim(), cancellationToken).ConfigureAwait(false)
        ?? throw new VietstarException(ErrorCode.NotFound);
}
