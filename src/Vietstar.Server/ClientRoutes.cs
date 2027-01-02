using System.Collections.Frozen;

namespace Vietstar.Server;

/// <summary>
/// The pages of the Angular application as its routes are written (apps/web/src/app: features/site/site.routes.ts,
/// core/routing/staff-routes.ts and the catch-alls of staff.routes.ts). A browser names its page in
/// a report that anybody can forge, so only what is listed here is repeated. client-routes.spec.ts of the web
/// application fails when a route is missing.
/// </summary>
internal static class ClientRoutes
{
    /// <summary>The label of a page that is not listed.</summary>
    internal const string Other = "other";

    private static readonly FrozenSet<string> Templates = FrozenSet.ToFrozenSet(
    [
        "/", "/products", "/products/:slug", "/contact", "/privacy", "/login", "/**",
        "/dashboard", "/profile", "/sessions",
        "/admin/users", "/admin/users/new", "/admin/users/:userId",
        "/admin/roles", "/admin/roles/new", "/admin/roles/:roleId",
        "/admin/audit",
        "/admin/products", "/admin/products/new", "/admin/products/:productId",
        "/admin/site", "/admin/leads",
        "/operations/branches", "/operations/branches/new", "/operations/branches/:code", "/operations/branches/:code/menu",
        "/operations/menu", "/operations/menu/items/new", "/operations/menu/items/:itemId",
        "/operations/menu/modifier-groups/new", "/operations/menu/modifier-groups/:groupId",
        "/operations/ingredients",
        "/operations/recipes", "/operations/recipes/modifiers/:modifierId", "/operations/recipes/:variantId",
        "/operations/stock", "/operations/stock/receive", "/operations/stock/coffee-batch", "/operations/figures", "/operations/audit",
        "/pos", "/pos/:branch", "/pos/:branch/orders", "/pos/:branch/preparation", "/pos/**",
    ], StringComparer.Ordinal);

    private static readonly FrozenSet<string> Words =
        Templates.SelectMany(static template => template.Split('/', StringSplitOptions.RemoveEmptyEntries)).ToFrozenSet(StringComparer.Ordinal);

    /// <summary>
    /// A metric's label: a whole known template or <see cref="Other"/>. Known words alone would not do, because their
    /// combinations have no end and each would be a series of its own.
    /// </summary>
    internal static string Label(string? route) => route is not null && Templates.Contains(route) ? route : Other;

    /// <summary>For the log, where a new route should still be recognizable: a word that no route has (an identifier, a name) becomes <c>*</c>.</summary>
    internal static string Mask(string? route)
    {
        var segments = (route ?? string.Empty).Split('/', 9, StringSplitOptions.RemoveEmptyEntries).Take(8);
        return "/" + string.Join('/', segments.Select(static s => Words.Contains(s) ? s : "*"));
    }
}
