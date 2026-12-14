namespace Vietstar.Identity.Domain;

/// <summary>
/// One entry of the central permission catalog (ADR 0004). Only catalog codes can authorize anything; codes read
/// from the database are parsed against the catalog and unknown ones are ignored.
/// </summary>
public sealed record PermissionEntry(string Code, string Description)
{
    public override string ToString() => Code;
}

/// <summary>The permission catalog, one section per module, in the legacy order.</summary>
public static class Permissions
{
    // Identity
    public static readonly PermissionEntry UsersRead = new("identity.users.read", "View user accounts");
    public static readonly PermissionEntry UsersCreate = new("identity.users.create", "Create user accounts");
    public static readonly PermissionEntry UsersUpdate = new("identity.users.update", "Edit user profiles and email addresses");
    public static readonly PermissionEntry UsersDisable = new("identity.users.disable", "Disable and re-enable user accounts");
    public static readonly PermissionEntry RolesRead = new("identity.roles.read", "View roles and role assignments");
    public static readonly PermissionEntry RolesCreate = new("identity.roles.create", "Create roles");
    public static readonly PermissionEntry RolesUpdate = new("identity.roles.update", "Edit roles and their permissions");
    public static readonly PermissionEntry RolesDelete = new("identity.roles.delete", "Delete unassigned roles");
    public static readonly PermissionEntry RolesAssign = new("identity.roles.assign", "Assign roles to and remove roles from users");
    public static readonly PermissionEntry PermissionsRead = new("identity.permissions.read", "View the permission catalog and user grants");
    public static readonly PermissionEntry PermissionsGrant = new("identity.permissions.grant", "Grant permissions directly to users");
    public static readonly PermissionEntry PermissionsRevoke = new("identity.permissions.revoke", "Revoke direct permission grants");
    public static readonly PermissionEntry SessionsRevoke = new("identity.sessions.revoke", "Revoke other users' sessions");
    public static readonly PermissionEntry AuditRead = new("identity.audit.read", "View the security audit trail");

    // Catalog
    public static readonly PermissionEntry CatalogProductsRead = new("catalog.products.read", "View catalog products, including drafts and archived products");
    public static readonly PermissionEntry CatalogProductsCreate = new("catalog.products.create", "Create catalog products");
    public static readonly PermissionEntry CatalogProductsUpdate = new("catalog.products.update", "Edit catalog product details; published products also need catalog.products.publish");
    public static readonly PermissionEntry CatalogProductsPublish = new("catalog.products.publish", "Publish and unpublish catalog products");
    public static readonly PermissionEntry CatalogProductsArchive = new("catalog.products.archive", "Archive and restore catalog products");
    public static readonly PermissionEntry CatalogPhotosManage = new("catalog.photos.manage", "Upload, describe, reorder and delete product photographs; published products also need catalog.products.publish");
    public static readonly PermissionEntry CatalogSiteUpdate = new("catalog.site.update", "Edit the contact details shown on the public website");

    /// <summary>Every catalog permission, in declaration order (the legacy <c>PermissionEntry::ALL</c>).</summary>
    public static readonly IReadOnlyList<PermissionEntry> All =
    [
        UsersRead, UsersCreate, UsersUpdate, UsersDisable, RolesRead, RolesCreate, RolesUpdate, RolesDelete, RolesAssign,
        PermissionsRead, PermissionsGrant, PermissionsRevoke, SessionsRevoke, AuditRead,
        CatalogProductsRead, CatalogProductsCreate, CatalogProductsUpdate, CatalogProductsPublish, CatalogProductsArchive,
        CatalogPhotosManage, CatalogSiteUpdate,
    ];

    private static readonly Dictionary<string, PermissionEntry> ByCode = All.ToDictionary(static p => p.Code, StringComparer.Ordinal);
    private static readonly Dictionary<string, int> Positions = All.Select(static (p, i) => (p.Code, i)).ToDictionary(static x => x.Code, static x => x.i, StringComparer.Ordinal);

    /// <summary>The catalog permission with this exact code, or null.</summary>
    public static PermissionEntry? Parse(string? code) => code is not null && ByCode.TryGetValue(code, out var permission) ? permission : null;

    /// <summary>Catalog order, used to sort permission sets the way the legacy enum ordering did.</summary>
    public static int Ordinal(PermissionEntry permission)
    {
        ArgumentNullException.ThrowIfNull(permission);
        return Positions.TryGetValue(permission.Code, out var position) ? position : int.MaxValue;
    }
}
