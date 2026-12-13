using FluentValidation;
using Mediator;
using Microsoft.EntityFrameworkCore;
using Vietstar.Application;
using Vietstar.Catalog.Domain;
using Vietstar.Catalog.Persistence;
using Vietstar.Catalog.Views;
using Vietstar.Database;
using Vietstar.Database.Pipeline;
using Vietstar.SharedKernel;

namespace Vietstar.Catalog.Features.UpdateProduct;

/// <summary>Replaces a product's editable fields at <see cref="ExpectedVersion"/>.</summary>
public sealed record UpdateProduct(Guid ProductId, long ExpectedVersion, ProductInput Fields) : IAppCommand<ProductView>
{
    static string IAppCommand<ProductView>.Name => "catalog.product.update";
}

internal sealed class UpdateProductValidator : AbstractValidator<UpdateProduct>
{
    public UpdateProductValidator() => RuleFor(x => x.Fields).Must(ProductDetails.IsValid);
}

internal sealed class UpdateProductAuthorizer(IAccessControl access) : IRequestAuthorizer<UpdateProduct>
{
    public ValueTask AuthorizeAsync(UpdateProduct request, OperationContext context, CancellationToken cancellationToken) =>
        CatalogAccess.RequireWithReadAsync(access, context, CatalogPermissions.ProductsUpdate, GrantLock.Shared, cancellationToken);
}

internal sealed class UpdateProductHandler(DatabaseSession session, IAccessControl access, AuditLog audit, IRequestContext request, IClock clock)
    : ICommandHandler<UpdateProduct, ProductView>
{
    public async ValueTask<ProductView> Handle(UpdateProduct command, CancellationToken cancellationToken)
    {
        var details = ProductDetails.Parse(command.Fields);
        var context = request.Current;
        var actor = CatalogAccess.Staff(context);
        await ProductStore.LockEditableAsync(session, access, context, command.ProductId, command.ExpectedVersion, cancellationToken)
            .ConfigureAwait(false);
        var specifications = ProductStore.WriteSpecifications(details.Specifications);
        try
        {
            await session.Db<CatalogDbContext>().Set<ProductRow>()
                .Where(p => p.Id == command.ProductId)
                .ExecuteUpdateAsync(set => set
                    .SetProperty(p => p.Slug, details.Slug.Value)
                    .SetProperty(p => p.Name, details.Name)
                    .SetProperty(p => p.Brand, details.Brand)
                    .SetProperty(p => p.Model, details.Model)
                    .SetProperty(p => p.Category, details.Category.Code())
                    .SetProperty(p => p.Condition, details.Condition.Code())
                    .SetProperty(p => p.Summary, details.Summary)
                    .SetProperty(p => p.Description, details.Description)
                    .SetProperty(p => p.Specifications, specifications)
                    .SetProperty(p => p.PriceVnd, details.PriceVnd), cancellationToken)
                .ConfigureAwait(false);
        }
        catch (Exception error) when (ProductStore.IsSlugConflict(error))
        {
            throw new VietstarException(ErrorCode.Conflict, "slug already in use", error);
        }
        var version = await ProductStore.TouchAsync(session, command.ProductId, actor, clock.UtcNow, cancellationToken).ConfigureAwait(false);
        await audit.AppendAsync(CatalogEvents.Updated, CatalogEvents.ProductAggregate, command.ProductId, cancellationToken).ConfigureAwait(false);
        ProductStore.Record(session, context, clock, command.ProductId, version, CatalogEvents.Updated);
        return await ProductStore.ReloadAsync(session, command.ProductId, cancellationToken).ConfigureAwait(false);
    }
}
