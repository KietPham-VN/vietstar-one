using Mediator;
using Vietstar.Application;
using Vietstar.Catalog.Domain;
using Vietstar.Catalog.Media;
using Vietstar.Catalog.Persistence;
using Vietstar.Catalog.Views;
using Vietstar.Database;
using Vietstar.Database.Pipeline;
using Vietstar.SharedKernel;

namespace Vietstar.Catalog.Features.DeleteProductImage;

/// <summary>
/// Removes a photograph's row. Its objects are deleted after the transaction commits, by
/// <see cref="ProductImages.DeleteAsync"/>; until then (or if that fails) they are orphans for the sweep, never a
/// dangling database reference.
/// </summary>
public sealed record DeleteProductImage(Guid ProductId, long ExpectedVersion, Guid ImageId) : IAppCommand<DeletedImage>
{
    static string IAppCommand<DeletedImage>.Name => "catalog.product.delete_image";
}

/// <summary>The product after the deletion and the object keys to remove once committed.</summary>
public sealed record DeletedImage(ProductView Product, ImageKeys Keys);

internal sealed class DeleteProductImageAuthorizer(IAccessControl access) : IRequestAuthorizer<DeleteProductImage>
{
    public ValueTask AuthorizeAsync(DeleteProductImage request, OperationContext context, CancellationToken cancellationToken) =>
        CatalogAccess.RequireWithReadAsync(access, context, CatalogPermissions.PhotosManage, GrantLock.Shared, cancellationToken);
}

internal sealed class DeleteProductImageHandler(
    DatabaseSession session, IAccessControl access, AuditLog audit, IRequestContext request, IClock clock)
    : ICommandHandler<DeleteProductImage, DeletedImage>
{
    public async ValueTask<DeletedImage> Handle(DeleteProductImage command, CancellationToken cancellationToken)
    {
        var context = request.Current;
        var actor = CatalogAccess.Staff(context);
        var status = await ProductStore.LockEditableAsync(session, access, context, command.ProductId, command.ExpectedVersion, cancellationToken)
            .ConfigureAwait(false);
        // A published product always keeps at least one photograph.
        if (status == ProductStatus.Published
            && await ProductStore.ImageCountAsync(session, command.ProductId, cancellationToken).ConfigureAwait(false) <= 1)
        {
            throw new VietstarException(ErrorCode.FailedPrecondition);
        }
        ImageKeys keys;
        await using (var delete = session.Sql(
            "DELETE FROM catalog_product_images WHERE id = $2 AND product_id = $1 RETURNING display_key, thumbnail_key"))
        {
            delete.Parameters.AddWithValue(command.ProductId);
            delete.Parameters.AddWithValue(command.ImageId);
            await using var reader = await delete.ExecuteReaderAsync(cancellationToken).ConfigureAwait(false);
            if (!await reader.ReadAsync(cancellationToken).ConfigureAwait(false))
            {
                throw new VietstarException(ErrorCode.NotFound);
            }
            keys = new ImageKeys(reader.GetString(0), reader.GetString(1));
        }
        // Close the gap so positions stay 0..n.
        await using (var close = session.Sql(
            """
            UPDATE catalog_product_images i SET position = r.rank - 1
            FROM (SELECT id, row_number() OVER (ORDER BY position) AS rank
                  FROM catalog_product_images WHERE product_id = $1) r
            WHERE i.id = r.id
            """))
        {
            close.Parameters.AddWithValue(command.ProductId);
            await close.ExecuteNonQueryAsync(cancellationToken).ConfigureAwait(false);
        }
        var version = await ProductStore.TouchAsync(session, command.ProductId, actor, clock.UtcNow, cancellationToken).ConfigureAwait(false);
        await audit.AppendAsync(CatalogEvents.AuditImageDeleted, CatalogEvents.ProductAggregate, command.ProductId, cancellationToken)
            .ConfigureAwait(false);
        ProductStore.Record(session, context, clock, command.ProductId, version, CatalogEvents.ImagesChanged);
        var product = await ProductStore.ReloadAsync(session, command.ProductId, cancellationToken).ConfigureAwait(false);
        return new DeletedImage(product, keys);
    }
}
