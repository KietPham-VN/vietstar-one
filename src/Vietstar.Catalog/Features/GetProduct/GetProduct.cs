using Mediator;
using Vietstar.Application;
using Vietstar.Catalog.Domain;
using Vietstar.Catalog.Persistence;
using Vietstar.Catalog.Views;
using Vietstar.Database;
using Vietstar.SharedKernel;

namespace Vietstar.Catalog.Features.GetProduct;

/// <summary>A product in any status, with its photographs (staff).</summary>
public sealed record GetProduct(Guid ProductId) : IAppQuery<ProductView>
{
    static string IAppQuery<ProductView>.Name => "catalog.product.get";
}

internal sealed class GetProductAuthorizer(IAccessControl access) : IRequestAuthorizer<GetProduct>
{
    public ValueTask AuthorizeAsync(GetProduct request, OperationContext context, CancellationToken cancellationToken) =>
        CatalogAccess.RequireAsync(access, context, CatalogPermissions.ProductsRead, GrantLock.None, cancellationToken);
}

internal sealed class GetProductHandler(DatabaseSession session) : IQueryHandler<GetProduct, ProductView>
{
    public async ValueTask<ProductView> Handle(GetProduct query, CancellationToken cancellationToken) =>
        await ProductStore.LoadAsync(session, query.ProductId, cancellationToken).ConfigureAwait(false)
        ?? throw new VietstarException(ErrorCode.NotFound);
}
