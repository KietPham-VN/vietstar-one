namespace Vietstar.Catalog.Domain;

/// <summary>
/// Product lifecycle: drafts are published (needs a photograph) or archived; published products return to draft
/// or are archived; archived products are restored as drafts.
/// </summary>
public enum Transition
{
    Publish,
    Unpublish,
    Archive,
    Restore,
}

public static class Transitions
{
    /// <summary>The permission each transition needs (besides reading products).</summary>
    public static string Permission(this Transition transition) => transition switch
    {
        Transition.Publish or Transition.Unpublish => CatalogPermissions.ProductsPublish,
        Transition.Archive or Transition.Restore => CatalogPermissions.ProductsArchive,
        _ => throw new ArgumentOutOfRangeException(nameof(transition)),
    };

    /// <summary>The state the transition leads to from <paramref name="from"/>, or null when it is not allowed.</summary>
    public static ProductStatus? Target(this Transition transition, ProductStatus from) => (transition, from) switch
    {
        (Transition.Publish, ProductStatus.Draft) => ProductStatus.Published,
        (Transition.Unpublish, ProductStatus.Published) => ProductStatus.Draft,
        (Transition.Archive, ProductStatus.Draft or ProductStatus.Published) => ProductStatus.Archived,
        (Transition.Restore, ProductStatus.Archived) => ProductStatus.Draft,
        _ => null,
    };

    /// <summary>Audit action and outbox event type.</summary>
    public static string Event(this Transition transition) => transition switch
    {
        Transition.Publish => CatalogEvents.Published,
        Transition.Unpublish => CatalogEvents.Unpublished,
        Transition.Archive => CatalogEvents.Archived,
        Transition.Restore => CatalogEvents.Restored,
        _ => throw new ArgumentOutOfRangeException(nameof(transition)),
    };
}

/// <summary>The catalog's permission codes, as in the identity permission catalog.</summary>
public static class CatalogPermissions
{
    public const string ProductsRead = "catalog.products.read";
    public const string ProductsCreate = "catalog.products.create";
    public const string ProductsUpdate = "catalog.products.update";
    public const string ProductsPublish = "catalog.products.publish";
    public const string ProductsArchive = "catalog.products.archive";
    public const string PhotosManage = "catalog.photos.manage";
    public const string SiteUpdate = "catalog.site.update";
    public const string LeadsRead = "catalog.leads.read";
    public const string LeadsManage = "catalog.leads.manage";
    public const string LeadsDelete = "catalog.leads.delete";
}

/// <summary>
/// Outbox event types (aggregate <see cref="ProductAggregate"/>, schema version 1, payload
/// <c>{"product_id","version"}</c>) and the audit actions, which reuse the event names where they coincide.
/// </summary>
public static class CatalogEvents
{
    public const string ProductAggregate = "catalog.product";
    public const string Created = "catalog.product.created";
    public const string Updated = "catalog.product.updated";
    public const string Published = "catalog.product.published";
    public const string Unpublished = "catalog.product.unpublished";
    public const string Archived = "catalog.product.archived";
    public const string Restored = "catalog.product.restored";
    public const string ImagesChanged = "catalog.product.images_changed";

    public const string AuditImageAdded = "catalog.product.image_added";
    public const string AuditImageUpdated = "catalog.product.image_updated";
    public const string AuditImagesReordered = "catalog.product.images_reordered";
    public const string AuditImageDeleted = "catalog.product.image_deleted";
    public const string AuditSiteUpdated = "catalog.site.updated";
    public const string SiteResourceType = "catalog.site";

    /// <summary>
    /// Lead audit records carry the lead's ID and, for an erasure, the reason code; never the visitor's name, number
    /// or note, because audit records are kept without limit while the lead itself is deleted.
    /// </summary>
    public const string LeadResourceType = "catalog.lead";

    /// <summary>
    /// A new website lead was stored. The payload is the lead's ID only; a subscriber reads the current lead, which
    /// may have been erased or have expired by then.
    /// </summary>
    public const string LeadSubmitted = "catalog.lead.submitted";

    public const string AuditLeadSubmitted = "catalog.lead.submitted";
    public const string AuditLeadUpdated = "catalog.lead.updated";
    public const string AuditLeadErased = "catalog.lead.erased";

    /// <summary>Site contact details have no aggregate; changes are audited against this fixed resource ID.</summary>
    public static readonly Guid SiteSettingsResource = Guid.Parse("01930000-0000-7000-8000-000000000001");
}

/// <summary>Identifiers as the legacy <c>Uuid::try_parse</c> accepted them: hyphenated, simple, braced or URN.</summary>
public static class CatalogIds
{
    public static bool TryParse(string? value, out Guid id)
    {
        id = Guid.Empty;
        if (value is null)
        {
            return false;
        }
        return value.Length switch
        {
            36 => Guid.TryParseExact(value, "D", out id),
            32 => Guid.TryParseExact(value, "N", out id),
            38 => Guid.TryParseExact(value, "B", out id),
            45 => value.StartsWith("urn:uuid:", StringComparison.Ordinal) && Guid.TryParseExact(value[9..], "D", out id),
            _ => false,
        };
    }

    public static Guid Parse(string? value) => TryParse(value, out var id) ? id : CatalogText.Fail<Guid>();
}
