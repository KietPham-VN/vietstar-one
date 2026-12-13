using FluentValidation;
using Mediator;
using Vietstar.Application;
using Vietstar.Catalog.Domain;
using Vietstar.Catalog.Persistence;
using Vietstar.Catalog.Views;
using Vietstar.Database;

namespace Vietstar.Catalog.Features.ListPublishedProducts;

/// <summary>Published products, newest first. Public: no session needed.</summary>
public sealed record ListPublishedProducts(
    int PageSize,
    string? PageToken = null,
    Category? Category = null,
    Condition? Condition = null,
    string Search = "") : IAppQuery<ProductPage>
{
    public const int DefaultPageSize = 12;

    static string IAppQuery<ProductPage>.Name => "catalog.product.list_published";
}

internal sealed class ListPublishedProductsValidator : AbstractValidator<ListPublishedProducts>
{
    public ListPublishedProductsValidator()
    {
        RuleFor(x => x.PageSize).InclusiveBetween(1, ProductListing.MaxPageSize);
        RuleFor(x => x.Search).Must(ProductListing.IsValidQuery);
        RuleFor(x => x.Category).IsInEnum();
        RuleFor(x => x.Condition).IsInEnum();
    }
}

internal sealed class ListPublishedProductsAuthorizer : AllowAnonymous<ListPublishedProducts>;

internal sealed class ListPublishedProductsHandler(DatabaseSession session) : IQueryHandler<ListPublishedProducts, ProductPage>
{
    public async ValueTask<ProductPage> Handle(ListPublishedProducts query, CancellationToken cancellationToken) =>
        await ProductListing.ListAsync(
            session, new ListFilter(null, query.Category, query.Condition, query.Search), publishedOnly: true,
            query.PageSize, query.PageToken, cancellationToken).ConfigureAwait(false);
}
