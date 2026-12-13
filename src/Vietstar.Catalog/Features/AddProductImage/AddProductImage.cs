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
        await using (var insert = session.Sql(
            """
            INSERT INTO catalog_product_images (
                id, product_id, position, alt_text, width, height, source_bytes, source_sha256,
                display_key, thumbnail_key, created_at, created_by
            ) VALUES ($1, $2,
                (SELECT COALESCE(max(position) + 1, 0) FROM catalog_product_images WHERE product_id = $2),
                $3, $4, $5, $6, $7, $8, $9, $10, $11)
            """))
        {
            insert.Parameters.AddWithValue(command.ImageId);
            insert.Parameters.AddWithValue(command.ProductId);
            insert.Parameters.AddWithValue(AltText.Parse(command.AltText));
            insert.Parameters.AddWithValue(command.Width);
            insert.Parameters.AddWithValue(command.Height);
            insert.Parameters.AddWithValue(command.SourceBytes);
            insert.Parameters.AddWithValue(command.SourceSha256);
            insert.Parameters.AddWithValue(command.Keys.Display);
            insert.Parameters.AddWithValue(command.Keys.Thumbnail);
            insert.Parameters.AddWithValue(now);
            insert.Parameters.AddWithValue(actor);
            await insert.ExecuteNonQueryAsync(cancellationToken).ConfigureAwait(false);
        }
        // The upload's intent ends with the transaction that records the image.
        var consumed = await session.Db<CatalogDbContext>().Set<MediaUploadRow>()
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
