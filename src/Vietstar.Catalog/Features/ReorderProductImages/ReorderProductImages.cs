using FluentValidation;
using Mediator;
using Microsoft.EntityFrameworkCore;
using NpgsqlTypes;
using Vietstar.Application;
using Vietstar.Catalog.Domain;
using Vietstar.Catalog.Persistence;
using Vietstar.Catalog.Views;
using Vietstar.Database;
using Vietstar.Database.Pipeline;
using Vietstar.SharedKernel;

namespace Vietstar.Catalog.Features.ReorderProductImages;

/// <summary><see cref="ImageIds"/> lists every image of the product in its new order; the first becomes the cover.</summary>
public sealed record ReorderProductImages(Guid ProductId, long ExpectedVersion, IReadOnlyList<Guid> ImageIds) : IAppCommand<ProductView>
{
    static string IAppCommand<ProductView>.Name => "catalog.product.reorder_images";
}

internal sealed class ReorderProductImagesValidator : AbstractValidator<ReorderProductImages>
{
    public ReorderProductImagesValidator() => RuleFor(x => x.ImageIds).NotNull();
}

internal sealed class ReorderProductImagesAuthorizer(IAccessControl access) : IRequestAuthorizer<ReorderProductImages>
{
    public ValueTask AuthorizeAsync(ReorderProductImages request, OperationContext context, CancellationToken cancellationToken) =>
        CatalogAccess.RequireWithReadAsync(access, context, CatalogPermissions.PhotosManage, GrantLock.Shared, cancellationToken);
}

internal sealed class ReorderProductImagesHandler(
    DatabaseSession session, IAccessControl access, AuditLog audit, IRequestContext request, IClock clock)
    : ICommandHandler<ReorderProductImages, ProductView>
{
    public async ValueTask<ProductView> Handle(ReorderProductImages command, CancellationToken cancellationToken)
    {
        var context = request.Current;
        var actor = CatalogAccess.Staff(context);
        await ProductStore.LockEditableAsync(session, access, context, command.ProductId, command.ExpectedVersion, cancellationToken)
            .ConfigureAwait(false);
        var current = await session.Db<CatalogDbContext>().Set<ProductImageRow>().AsNoTracking()
            .Where(i => i.ProductId == command.ProductId).Select(i => i.Id)
            .ToListAsync(cancellationToken).ConfigureAwait(false);
        // The new order must name every image exactly once.
        var requested = command.ImageIds.ToList();
        current.Sort();
        requested.Sort();
        if (!current.SequenceEqual(requested))
        {
            throw new VietstarException(ErrorCode.InvalidInput);
        }
        // Positions are unique per product but checked at commit (deferrable), so they can be swapped here.
        await using (var reorder = session.Sql(
            """
            UPDATE catalog_product_images i SET position = o.position - 1
            FROM unnest($2::uuid[]) WITH ORDINALITY AS o(id, position)
            WHERE i.product_id = $1 AND i.id = o.id
            """))
        {
            reorder.Parameters.AddWithValue(command.ProductId);
            reorder.Parameters.Add(ProductStore.Typed(NpgsqlDbType.Array | NpgsqlDbType.Uuid, command.ImageIds.ToArray()));
            await reorder.ExecuteNonQueryAsync(cancellationToken).ConfigureAwait(false);
        }
        var version = await ProductStore.TouchAsync(session, command.ProductId, actor, clock.UtcNow, cancellationToken).ConfigureAwait(false);
        await audit.AppendAsync(CatalogEvents.AuditImagesReordered, CatalogEvents.ProductAggregate, command.ProductId, cancellationToken)
            .ConfigureAwait(false);
        ProductStore.Record(session, context, clock, command.ProductId, version, CatalogEvents.ImagesChanged);
        return await ProductStore.ReloadAsync(session, command.ProductId, cancellationToken).ConfigureAwait(false);
    }
}
