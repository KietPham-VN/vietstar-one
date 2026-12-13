using Mediator;
using Microsoft.EntityFrameworkCore;
using Vietstar.Application;
using Vietstar.Catalog.Domain;
using Vietstar.Catalog.Persistence;
using Vietstar.Database;
using Vietstar.SharedKernel;

namespace Vietstar.Catalog.Features.CheckImageUpload;

/// <summary>
/// Cheap, unlocked checks before an upload takes a processing slot; <c>AddProductImage</c> repeats each under lock.
/// A retry with an idempotency key must replay its stored result even though the product has moved on since,
/// so only permissions are checked for it (<see cref="CheckState"/> false).
/// </summary>
public sealed record CheckImageUpload(Guid ProductId, long ExpectedVersion, bool CheckState) : IAppQuery<bool>
{
    static string IAppQuery<bool>.Name => "catalog.product.check_upload";
}

internal sealed class CheckImageUploadAuthorizer(IAccessControl access) : IRequestAuthorizer<CheckImageUpload>
{
    public ValueTask AuthorizeAsync(CheckImageUpload request, OperationContext context, CancellationToken cancellationToken) =>
        CatalogAccess.RequireWithReadAsync(access, context, CatalogPermissions.PhotosManage, GrantLock.None, cancellationToken);
}

internal sealed class CheckImageUploadHandler(DatabaseSession session, IAccessControl access, IRequestContext request)
    : IQueryHandler<CheckImageUpload, bool>
{
    public async ValueTask<bool> Handle(CheckImageUpload query, CancellationToken cancellationToken)
    {
        if (!query.CheckState)
        {
            return true;
        }
        var db = session.Db<CatalogDbContext>();
        var row = await db.Set<ProductRow>().AsNoTracking()
            .Where(p => p.Id == query.ProductId)
            .Select(p => new { p.Status, p.Version, Images = db.Set<ProductImageRow>().Count(i => i.ProductId == p.Id) })
            .FirstOrDefaultAsync(cancellationToken).ConfigureAwait(false)
            ?? throw new VietstarException(ErrorCode.NotFound);
        if (row.Version != query.ExpectedVersion)
        {
            throw new VietstarException(ErrorCode.ConcurrencyConflict);
        }
        if (row.Images >= CatalogLimits.MaxImagesPerProduct)
        {
            throw new VietstarException(ErrorCode.ResourceExhausted);
        }
        var status = CatalogCodes.TryParseStatus(row.Status, out var parsed) ? parsed : throw new VietstarException(ErrorCode.Internal);
        switch (status)
        {
            case ProductStatus.Archived:
                throw new VietstarException(ErrorCode.FailedPrecondition);
            case ProductStatus.Published:
                await CatalogAccess.RequireAsync(access, request.Current, CatalogPermissions.ProductsPublish, GrantLock.None, cancellationToken)
                    .ConfigureAwait(false);
                break;
            default:
                break;
        }
        return true;
    }
}
