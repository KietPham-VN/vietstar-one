using FluentValidation;
using Mediator;
using Vietstar.Application;
using Vietstar.Catalog.Domain;
using Vietstar.Catalog.Persistence;
using Vietstar.Catalog.Views;
using Vietstar.Database;
using Vietstar.Database.Pipeline;
using Vietstar.SharedKernel;

namespace Vietstar.Catalog.Features.CreateProduct;

/// <summary>Creates a draft product (version 1). Clients may retry with an idempotency key.</summary>
public sealed record CreateProduct(ProductInput Fields, string? IdempotencyKey = null) : IAppCommand<ProductView>, IIdempotentCommand
{
    static string IAppCommand<ProductView>.Name => "catalog.product.create";

    string? IIdempotentCommand.IdempotencyKey => string.IsNullOrEmpty(IdempotencyKey) ? null : IdempotencyKey;

    public byte[] CanonicalRequest() => ProductDetails.Parse(Fields).Canonical();
}

internal sealed class CreateProductValidator : AbstractValidator<CreateProduct>
{
    public CreateProductValidator() => RuleFor(x => x.Fields).Must(ProductDetails.IsValid);
}

internal sealed class CreateProductAuthorizer(IAccessControl access) : IRequestAuthorizer<CreateProduct>
{
    public ValueTask AuthorizeAsync(CreateProduct request, OperationContext context, CancellationToken cancellationToken) =>
        CatalogAccess.RequireWithReadAsync(access, context, CatalogPermissions.ProductsCreate, GrantLock.Shared, cancellationToken);
}

internal sealed class CreateProductHandler(DatabaseSession session, AuditLog audit, IRequestContext request, IClock clock)
    : ICommandHandler<CreateProduct, ProductView>
{
    public async ValueTask<ProductView> Handle(CreateProduct command, CancellationToken cancellationToken)
    {
        var details = ProductDetails.Parse(command.Fields);
        var context = request.Current;
        var actor = CatalogAccess.Staff(context);
        var id = UuidV7.New();
        var now = clock.UtcNow;
        var db = session.Db<CatalogDbContext>();
        db.Add(new ProductRow
        {
            Id = id,
            Slug = details.Slug.Value,
            Name = details.Name,
            Brand = details.Brand,
            Model = details.Model,
            Category = details.Category.Code(),
            Condition = details.Condition.Code(),
            Summary = details.Summary,
            Description = details.Description,
            Specifications = ProductStore.WriteSpecifications(details.Specifications),
            PriceVnd = details.PriceVnd,
            Status = ProductStatus.Draft.Code(),
            Version = 1,
            CreatedAt = now,
            UpdatedAt = now,
            CreatedBy = actor,
            UpdatedBy = actor,
        });
        try
        {
            await db.SaveChangesAsync(cancellationToken).ConfigureAwait(false);
        }
        catch (Exception error) when (ProductStore.IsSlugConflict(error))
        {
            throw new VietstarException(ErrorCode.Conflict, "slug already in use", error);
        }
        await audit.AppendAsync(CatalogEvents.Created, CatalogEvents.ProductAggregate, id, cancellationToken).ConfigureAwait(false);
        ProductStore.Record(session, context, clock, id, 1, CatalogEvents.Created);
        return await ProductStore.ReloadAsync(session, id, cancellationToken).ConfigureAwait(false);
    }
}
