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

namespace Vietstar.Catalog.Features.UpdateProductImage;

/// <summary>Changes a photograph's alternative text.</summary>
public sealed record UpdateProductImage(Guid ProductId, long ExpectedVersion, Guid ImageId, string AltText) : IAppCommand<ProductView>
{
    static string IAppCommand<ProductView>.Name => "catalog.product.update_image";
}

internal sealed class UpdateProductImageValidator : AbstractValidator<UpdateProductImage>
{
    public UpdateProductImageValidator() => RuleFor(x => x.AltText).Must(Domain.AltText.IsValid);
}

internal sealed class UpdateProductImageAuthorizer(IAccessControl access) : IRequestAuthorizer<UpdateProductImage>
{
    public ValueTask AuthorizeAsync(UpdateProductImage request, OperationContext context, CancellationToken cancellationToken) =>
        CatalogAccess.RequireWithReadAsync(access, context, CatalogPermissions.PhotosManage, GrantLock.Shared, cancellationToken);
}

internal sealed class UpdateProductImageHandler(
    DatabaseSession session, IAccessControl access, AuditLog audit, IRequestContext request, IClock clock)
    : ICommandHandler<UpdateProductImage, ProductView>
{
    public async ValueTask<ProductView> Handle(UpdateProductImage command, CancellationToken cancellationToken)
    {
        var alt = AltText.Parse(command.AltText);
        var context = request.Current;
        var actor = CatalogAccess.Staff(context);
        await ProductStore.LockEditableAsync(session, access, context, command.ProductId, command.ExpectedVersion, cancellationToken)
            .ConfigureAwait(false);
        var updated = await session.Db<CatalogDbContext>().Set<ProductImageRow>()
            .Where(i => i.Id == command.ImageId && i.ProductId == command.ProductId)
            .ExecuteUpdateAsync(set => set.SetProperty(i => i.AltText, alt), cancellationToken)
            .ConfigureAwait(false);
        if (updated == 0)
        {
            throw new VietstarException(ErrorCode.NotFound);
        }
        var version = await ProductStore.TouchAsync(session, command.ProductId, actor, clock.UtcNow, cancellationToken).ConfigureAwait(false);
        await audit.AppendAsync(CatalogEvents.AuditImageUpdated, CatalogEvents.ProductAggregate, command.ProductId, cancellationToken)
            .ConfigureAwait(false);
        ProductStore.Record(session, context, clock, command.ProductId, version, CatalogEvents.ImagesChanged);
        return await ProductStore.ReloadAsync(session, command.ProductId, cancellationToken).ConfigureAwait(false);
    }
}
