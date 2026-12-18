using Mediator;
using Microsoft.EntityFrameworkCore;
using Vietstar.Application;
using Vietstar.Database;
using Vietstar.Operations.Menu.Persistence;
using Vietstar.Operations.Persistence;
using Vietstar.SharedKernel;

namespace Vietstar.Operations.Menu.Features;

/// <summary>The company menu: categories in order, items by name with their sizes.</summary>
public sealed record GetMenu : IAppQuery<MenuView>, ICompanyRequest
{
    static string IAppQuery<MenuView>.Name => "operations.menu.get";
}

internal sealed class GetMenuAuthorizer(IAccessControl access) : IRequestAuthorizer<GetMenu>
{
    public ValueTask AuthorizeAsync(GetMenu request, OperationContext context, CancellationToken cancellationToken) =>
        OperationsAccess.RequireCompanyAsync(access, context, OperationsPermissions.MenuRead, GrantLock.None, cancellationToken);
}

internal sealed class GetMenuHandler(DatabaseSession session) : IQueryHandler<GetMenu, MenuView>
{
    public async ValueTask<MenuView> Handle(GetMenu query, CancellationToken cancellationToken)
    {
        var db = session.Db<OperationsDbContext>();
        var categories = await db.Set<CategoryRow>().OrderBy(x => x.Position).ToListAsync(cancellationToken).ConfigureAwait(false);
        var items = await db.Set<ItemRow>().OrderBy(x => x.Name).ToListAsync(cancellationToken).ConfigureAwait(false);
        var variants = (await db.Set<VariantRow>().ToListAsync(cancellationToken).ConfigureAwait(false)).ToLookup(v => v.ItemId);
        return new MenuView([.. categories.Select(MenuViews.Of)], [.. items.Select(i => MenuViews.Of(i, variants[i.Id]))]);
    }
}
