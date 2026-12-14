using FluentValidation;
using Mediator;
using Vietstar.Application;
using Vietstar.Catalog.Domain;
using Vietstar.Catalog.Persistence;
using Vietstar.Catalog.Views;
using Vietstar.Database;
using Vietstar.SharedKernel;

namespace Vietstar.Catalog.Features.ListProducts;

/// <summary>Every product in any status, most recently changed first (staff).</summary>
public sealed record ListProducts(
    int PageSize,
    string? PageToken = null,
    ProductStatus? Status = null,
    Category? Category = null,
    Condition? Condition = null,
    string Search = "") : IAppQuery<ProductPage>
{
    static string IAppQuery<ProductPage>.Name => "catalog.product.list";
}

internal sealed class ListProductsValidator : AbstractValidator<ListProducts>
{
    public ListProductsValidator()
    {
        RuleFor(x => x.PageSize).InclusiveBetween(1, ProductListing.MaxPageSize);
        RuleFor(x => x.Search).Must(ProductListing.IsValidQuery);
        RuleFor(x => x.Status).IsInEnum();
        RuleFor(x => x.Category).IsInEnum();
        RuleFor(x => x.Condition).IsInEnum();
    }
}

internal sealed class ListProductsAuthorizer(IAccessControl access) : IRequestAuthorizer<ListProducts>
{
    // Authorization and the read share one snapshot (legacy audit defect D9).
    public ValueTask AuthorizeAsync(ListProducts request, OperationContext context, CancellationToken cancellationToken) =>
        CatalogAccess.RequireAsync(access, context, CatalogPermissions.ProductsRead, GrantLock.None, cancellationToken);
}

internal sealed class ListProductsHandler(DatabaseSession session) : IQueryHandler<ListProducts, ProductPage>
{
    public async ValueTask<ProductPage> Handle(ListProducts query, CancellationToken cancellationToken) =>
        await ProductListing.ListAsync(
            session, new ListFilter(query.Status, query.Category, query.Condition, query.Search), publishedOnly: false,
            query.PageSize, query.PageToken, cancellationToken).ConfigureAwait(false);
}
