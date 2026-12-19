using Mediator;
using Microsoft.EntityFrameworkCore;
using Vietstar.Application;
using Vietstar.Database;
using Vietstar.Operations.Menu.Persistence;
using Vietstar.Operations.Persistence;
using Vietstar.SharedKernel;

namespace Vietstar.Operations.Menu.Features;

/// <summary>The company menu: categories in order, items by name with their sizes and groups, modifier groups in the order they were created.</summary>
public sealed record GetMenu : IAppQuery<MenuView>, IAnyBranchRequest
{
    static string IAppQuery<MenuView>.Name => "operations.menu.get";
}

internal sealed class GetMenuAuthorizer(IAccessControl access, DatabaseSession session) : IRequestAuthorizer<GetMenu>
{
    // Company master data, the same for every branch: read by its holders at any active branch, managed at Global.
    public ValueTask AuthorizeAsync(GetMenu request, OperationContext context, CancellationToken cancellationToken) =>
        OperationsAccess.RequireAtActiveBranchAsync(access, session, context, OperationsPermissions.MenuRead, cancellationToken);
}

internal sealed class GetMenuHandler(DatabaseSession session) : IQueryHandler<GetMenu, MenuView>
{
    public async ValueTask<MenuView> Handle(GetMenu query, CancellationToken cancellationToken)
    {
        var db = session.Db<OperationsDbContext>();
        var categories = await db.Set<CategoryRow>().OrderBy(x => x.Position).ToListAsync(cancellationToken).ConfigureAwait(false);
        var items = await db.Set<ItemRow>().OrderBy(x => x.Name).ToListAsync(cancellationToken).ConfigureAwait(false);
        var variants = (await db.Set<VariantRow>().ToListAsync(cancellationToken).ConfigureAwait(false)).ToLookup(v => v.ItemId);
        var attached = (await db.Set<ItemModifierGroupRow>().ToListAsync(cancellationToken).ConfigureAwait(false)).ToLookup(g => g.ItemId);
        var groups = await db.Set<ModifierGroupRow>().OrderBy(x => x.CreatedAt).ThenBy(x => x.Id).ToListAsync(cancellationToken).ConfigureAwait(false);
        var modifiers = (await db.Set<ModifierRow>().ToListAsync(cancellationToken).ConfigureAwait(false)).ToLookup(m => m.GroupId);
        return new MenuView(
            [.. categories.Select(MenuViews.Of)],
            [.. items.Select(i => MenuViews.Of(i, variants[i.Id], attached[i.Id]))],
            [.. groups.Select(g => MenuViews.Of(g, modifiers[g.Id]))]);
    }
}
