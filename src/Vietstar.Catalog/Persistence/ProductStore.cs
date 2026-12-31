using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.Json.Serialization;
using Microsoft.EntityFrameworkCore;
using Npgsql;
using NpgsqlTypes;
using Vietstar.Application;
using Vietstar.Catalog.Domain;
using Vietstar.Catalog.Features;
using Vietstar.Catalog.Views;
using Vietstar.Database;
using Vietstar.SharedKernel;

namespace Vietstar.Catalog.Persistence;

/// <summary>Product reads and the row-level steps every product command shares (legacy <c>commands/mod.rs</c>, <c>views.rs</c>).</summary>
internal static class ProductStore
{
    public const string SlugConstraint = "catalog_products_slug_key";

    private static readonly JsonSerializerOptions SpecificationJson = new()
    {
        UnmappedMemberHandling = JsonUnmappedMemberHandling.Disallow,
        RespectNullableAnnotations = true,
        RespectRequiredConstructorParameters = true,
    };

    /// <summary>Locks a product row (<c>FOR UPDATE</c>) and checks the caller's expected version.</summary>
    public static async Task<ProductStatus> LockAsync(DatabaseSession session, Guid product, long expectedVersion, CancellationToken cancellationToken)
    {
        await using var command = session.Sql("SELECT status, version FROM catalog_products WHERE id = $1 FOR UPDATE");
        command.Parameters.AddWithValue(product);
        await using var reader = await command.ExecuteReaderAsync(cancellationToken).ConfigureAwait(false);
        if (!await reader.ReadAsync(cancellationToken).ConfigureAwait(false))
        {
            throw new VietstarException(ErrorCode.NotFound);
        }
        var status = reader.GetString(0);
        var version = reader.GetInt64(1);
        if (version != expectedVersion)
        {
            throw new VietstarException(ErrorCode.ConcurrencyConflict);
        }
        return CatalogCodes.TryParseStatus(status, out var parsed) ? parsed : throw new VietstarException(ErrorCode.Internal);
    }

    /// <summary>
    /// Locks a product for a change to its content. Archived products are read only. A published product's
    /// content is live on the website, so changing it also needs the permission to publish.
    /// </summary>
    public static async Task<ProductStatus> LockEditableAsync(
        DatabaseSession session, IAccessControl access, OperationContext context, Guid product, long expectedVersion,
        CancellationToken cancellationToken)
    {
        var status = await LockAsync(session, product, expectedVersion, cancellationToken).ConfigureAwait(false);
        switch (status)
        {
            case ProductStatus.Archived:
                throw new VietstarException(ErrorCode.FailedPrecondition);
            case ProductStatus.Published:
                await CatalogAccess.RequireAsync(access, context, CatalogPermissions.ProductsPublish, GrantLock.Shared, cancellationToken)
                    .ConfigureAwait(false);
                break;
            default:
                break;
        }
        return status;
    }

    /// <summary>Advances the product's version after a change to it or its images.</summary>
    public static async Task<long> TouchAsync(DatabaseSession session, Guid product, Guid actor, DateTimeOffset now, CancellationToken cancellationToken)
    {
        await using var command = session.Sql(
            """
            UPDATE catalog_products
            SET version = version + 1, updated_at = $3, updated_by = $2
            WHERE id = $1 RETURNING version
            """);
        command.Parameters.AddWithValue(product);
        command.Parameters.AddWithValue(actor);
        command.Parameters.AddWithValue(now);
        return (long)(await command.ExecuteScalarAsync(cancellationToken).ConfigureAwait(false)
            ?? throw new VietstarException(ErrorCode.Internal));
    }

    public static Task<int> ImageCountAsync(DatabaseSession session, Guid product, CancellationToken cancellationToken) =>
        session.Db<CatalogDbContext>().Set<ProductImageRow>().CountAsync(i => i.ProductId == product, cancellationToken);

    /// <summary>The product as a command just left it; it must exist.</summary>
    public static async Task<ProductView> ReloadAsync(DatabaseSession session, Guid product, CancellationToken cancellationToken) =>
        await LoadAsync(session, product, cancellationToken).ConfigureAwait(false) ?? throw new VietstarException(ErrorCode.Internal);

    public static async Task<ProductView?> LoadAsync(DatabaseSession session, Guid id, CancellationToken cancellationToken)
    {
        var row = await session.Db<CatalogDbContext>().Set<ProductRow>().AsNoTracking()
            .Where(p => p.Id == id).FirstOrDefaultAsync(cancellationToken).ConfigureAwait(false);
        return await HydrateAsync(session, row, cancellationToken).ConfigureAwait(false);
    }

    public static async Task<ProductView?> LoadPublishedAsync(DatabaseSession session, string slug, CancellationToken cancellationToken)
    {
        var row = await session.Db<CatalogDbContext>().Set<ProductRow>().AsNoTracking()
            .Where(p => p.Slug == slug && p.Status == "published").FirstOrDefaultAsync(cancellationToken).ConfigureAwait(false);
        return await HydrateAsync(session, row, cancellationToken).ConfigureAwait(false);
    }

    private static async Task<ProductView?> HydrateAsync(DatabaseSession session, ProductRow? row, CancellationToken cancellationToken)
    {
        if (row is null)
        {
            return null;
        }
        var images = await session.Db<CatalogDbContext>().Set<ProductImageRow>().AsNoTracking()
            .Where(i => i.ProductId == row.Id)
            .OrderBy(i => i.Position)
            .Select(i => new ImageView(i.Id, i.Position, i.AltText, i.Width, i.Height, i.HasWebp))
            .ToListAsync(cancellationToken).ConfigureAwait(false);
        return new ProductView(
            row.Id,
            row.Slug,
            row.Name,
            row.Brand,
            row.Model,
            CatalogCodes.StoredCategory(row.Category),
            CatalogCodes.StoredCondition(row.Condition),
            row.Summary,
            row.Description,
            ReadSpecifications(row.Specifications),
            row.PriceVnd,
            CatalogCodes.StoredStatus(row.Status),
            row.PublishedAt?.ToUniversalTime(),
            row.Version,
            row.CreatedAt.ToUniversalTime(),
            row.UpdatedAt.ToUniversalTime(),
            images);
    }

    public static string WriteSpecifications(IReadOnlyList<Specification> specifications) =>
        JsonSerializer.Serialize(specifications, SpecificationJson);

    public static IReadOnlyList<Specification> ReadSpecifications(string json) =>
        JsonSerializer.Deserialize<List<Specification>>(json, SpecificationJson)
        ?? throw new InvalidOperationException("stored specifications are not an array");

    /// <summary>
    /// Records a product lifecycle event for the version just written. Payloads carry identifiers only;
    /// subscribers read current state from the catalog.
    /// </summary>
    public static void Record(DatabaseSession session, OperationContext context, IClock clock, Guid product, long version, string eventType)
    {
        var aggregate = new AggregateRef(AggregateId.From(product), CatalogEvents.ProductAggregate, AggregateVersion.From(version));
        session.Events.Record(
            EventMetadata.Create(aggregate, eventType, 1, context, clock),
            new JsonObject { ["product_id"] = product.ToString(), ["version"] = version });
    }

    /// <summary>
    /// Only a duplicate slug is the caller's conflict. Any other unique violation (image keys and positions, audit
    /// or outbox rows) is a defect and stays "infrastructure unavailable" (legacy audit defect D10).
    /// </summary>
    public static bool IsSlugConflict(Exception error) => DatabaseErrors.IsUniqueViolation(error, SlugConstraint);

    public static NpgsqlParameter Typed(NpgsqlDbType type, object? value) => new() { NpgsqlDbType = type, Value = value ?? DBNull.Value };
}
