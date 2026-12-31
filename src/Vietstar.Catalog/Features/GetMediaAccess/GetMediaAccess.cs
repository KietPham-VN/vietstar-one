using Mediator;
using Microsoft.EntityFrameworkCore;
using Vietstar.Application;
using Vietstar.Catalog.Domain;
using Vietstar.Catalog.Media;
using Vietstar.Catalog.Persistence;
using Vietstar.Database;
using Vietstar.SharedKernel;

namespace Vietstar.Catalog.Features.GetMediaAccess;

/// <summary>
/// Where a photograph rendition is stored and whether the caller may see it, decided from the database alone so a
/// cache revalidation never downloads the object (legacy audit defect D8). Renditions of published products are
/// public; others only for staff who may read the catalog. Everyone else gets null, exactly as for an image
/// that does not exist.
/// </summary>
public sealed record GetMediaAccess(Guid ImageId, MediaVariant Variant) : IAppQuery<MediaAccess?>
{
    static string IAppQuery<MediaAccess?>.Name => "catalog.media.access";
}

/// <summary>The object key of an allowed rendition and whether it may be cached publicly.</summary>
public sealed record MediaAccess(string Key, bool Public);

/// <summary>Visibility is decided by the handler from the product's status, so the request itself is anonymous.</summary>
internal sealed class GetMediaAccessAuthorizer : AllowAnonymous<GetMediaAccess>;

internal sealed class GetMediaAccessHandler(DatabaseSession session, IAccessControl access, IRequestContext request)
    : IQueryHandler<GetMediaAccess, MediaAccess?>
{
    public async ValueTask<MediaAccess?> Handle(GetMediaAccess query, CancellationToken cancellationToken)
    {
        var db = session.Db<CatalogDbContext>();
        var row = await db.Set<ProductImageRow>().AsNoTracking()
            .Where(i => i.Id == query.ImageId)
            .Join(db.Set<ProductRow>(), i => i.ProductId, p => p.Id, (i, p) => new { i.DisplayKey, i.ThumbnailKey, i.HasWebp, i.Width, i.Height, p.Status })
            .FirstOrDefaultAsync(cancellationToken).ConfigureAwait(false);
        if (row is null)
        {
            return null;
        }
        var isWebp = query.Variant is not (MediaVariant.Display or MediaVariant.Thumbnail);
        if (isWebp && !(row.HasWebp && WebpRenditions.Of(row.Width, row.Height).Any(r => r.Variant == query.Variant)))
        {
            return null;
        }
        var isPublic = row.Status == ProductStatus.Published.Code();
        if (!isPublic)
        {
            var context = request.Current;
            if (context.Actor is not Actor.PrincipalActor)
            {
                return null;
            }
            try
            {
                await access.RequireAsync(context, CatalogPermissions.ProductsRead, AccessScope.Global, GrantLock.None, cancellationToken)
                    .ConfigureAwait(false);
            }
            catch (VietstarException error) when (error.Code is ErrorCode.Unauthenticated or ErrorCode.PermissionDenied)
            {
                return null;
            }
        }
        return new MediaAccess(new ImageKeys(row.DisplayKey, row.ThumbnailKey).Of(query.Variant), isPublic);
    }
}
