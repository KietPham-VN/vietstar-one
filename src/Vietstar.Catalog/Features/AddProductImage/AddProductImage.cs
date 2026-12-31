using System.Security.Cryptography;
using FluentValidation;
using Mediator;
using Microsoft.EntityFrameworkCore;
using Vietstar.Application;
using Vietstar.Catalog.Domain;
using Vietstar.Catalog.Media;
using Vietstar.Catalog.Persistence;
using Vietstar.Catalog.Views;
using Vietstar.Database;
using Vietstar.Database.Pipeline;
using Vietstar.SharedKernel;

namespace Vietstar.Catalog.Features.AddProductImage;

/// <summary>
/// Records a photograph whose renditions are already stored, consuming the upload's intent. Sent only by
/// <see cref="ProductImages.UploadAsync"/>, which processes and stores the image first.
/// </summary>
public sealed record AddProductImage(
    Guid ProductId,
    long ExpectedVersion,
    Guid ImageId,
    ImageKeys Keys,
    string AltText,
    int Width,
    int Height,
    int SourceBytes,
    byte[] SourceSha256,
    string? IdempotencyKey = null) : IAppCommand<UploadedImage>, IIdempotentCommand
{
    static string IAppCommand<UploadedImage>.Name => "catalog.product.add_image";

    string? IIdempotentCommand.IdempotencyKey => string.IsNullOrEmpty(IdempotencyKey) ? null : IdempotencyKey;

    /// <summary>The legacy <c>json!([product, expected_version, alt, hex(source_sha256)])</c>.</summary>
    public byte[] CanonicalRequest() => CanonicalJson.Array()
        .Text(ProductId.ToString())
        .Number(ExpectedVersion)
        .Text(AltText)
        .Text(Convert.ToHexStringLower(SourceSha256))
        .EndArray()
        .ToUtf8Bytes();
}

internal sealed class AddProductImageValidator : AbstractValidator<AddProductImage>
{
    public AddProductImageValidator()
    {
        RuleFor(x => x.AltText).Must(Domain.AltText.IsValid);
        RuleFor(x => x.Keys).NotNull();
        RuleFor(x => x.Width).GreaterThan(0);
        RuleFor(x => x.Height).GreaterThan(0);
        RuleFor(x => x.SourceBytes).GreaterThan(0);
        RuleFor(x => x.SourceSha256).Must(static hash => hash is { Length: SHA256.HashSizeInBytes });
    }
}

internal sealed class AddProductImageAuthorizer(IAccessControl access) : IRequestAuthorizer<AddProductImage>
{
    public ValueTask AuthorizeAsync(AddProductImage request, OperationContext context, CancellationToken cancellationToken) =>
        CatalogAccess.RequireWithReadAsync(access, context, CatalogPermissions.PhotosManage, GrantLock.Shared, cancellationToken);
}

internal sealed class AddProductImageHandler(
    DatabaseSession session, IAccessControl access, AuditLog audit, IRequestContext request, IClock clock)
    : ICommandHandler<AddProductImage, UploadedImage>
{
    public async ValueTask<UploadedImage> Handle(AddProductImage command, CancellationToken cancellationToken)
    {
        var context = request.Current;
        var actor = CatalogAccess.Staff(context);
        await ProductStore.LockEditableAsync(session, access, context, command.ProductId, command.ExpectedVersion, cancellationToken)
            .ConfigureAwait(false);
        if (await ProductStore.ImageCountAsync(session, command.ProductId, cancellationToken).ConfigureAwait(false)
            >= CatalogLimits.MaxImagesPerProduct)
        {
            throw new VietstarException(ErrorCode.ResourceExhausted);
        }
        var now = clock.UtcNow;
        var db = session.Db<CatalogDbContext>();
        // The new image goes last; the product row lock serializes every change to its images.
        var last = await db.Set<ProductImageRow>().Where(i => i.ProductId == command.ProductId)
            .MaxAsync(i => (int?)i.Position, cancellationToken).ConfigureAwait(false);
        db.Add(new ProductImageRow
        {
            Id = command.ImageId,
            ProductId = command.ProductId,
            Position = last + 1 ?? 0,
            AltText = AltText.Parse(command.AltText),
            Width = command.Width,
            Height = command.Height,
            SourceBytes = command.SourceBytes,
            SourceSha256 = command.SourceSha256,
            DisplayKey = command.Keys.Display,
            ThumbnailKey = command.Keys.Thumbnail,
            HasWebp = true,
            CreatedAt = now,
            CreatedBy = actor,
        });
        await db.SaveChangesAsync(cancellationToken).ConfigureAwait(false);
        // The upload's intent ends with the transaction that records the image.
        var consumed = await db.Set<MediaUploadRow>()
            .Where(u => u.ImageId == command.ImageId && u.ProductId == command.ProductId)
            .ExecuteDeleteAsync(cancellationToken).ConfigureAwait(false);
        if (consumed != 1)
        {
            throw new VietstarException(ErrorCode.Internal);
        }
        var version = await ProductStore.TouchAsync(session, command.ProductId, actor, now, cancellationToken).ConfigureAwait(false);
        await audit.AppendAsync(CatalogEvents.AuditImageAdded, CatalogEvents.ProductAggregate, command.ProductId, cancellationToken)
            .ConfigureAwait(false);
        ProductStore.Record(session, context, clock, command.ProductId, version, CatalogEvents.ImagesChanged);
        var product = await ProductStore.ReloadAsync(session, command.ProductId, cancellationToken).ConfigureAwait(false);
        return new UploadedImage(product, command.ImageId);
    }
}
