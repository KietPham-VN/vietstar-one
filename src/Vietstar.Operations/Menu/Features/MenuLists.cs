using FluentValidation;
using Mediator;
using Microsoft.EntityFrameworkCore;
using Vietstar.Application;
using Vietstar.Database;
using Vietstar.Operations.Menu.Persistence;
using Vietstar.Operations.Persistence;
using Vietstar.SharedKernel;

namespace Vietstar.Operations.Menu.Features;

/// <summary>
/// The company's items by name, a page at a time (keyset, <see cref="NamePages"/>), with their sizes and groups: of
/// one category or of all, and only those on sale when <paramref name="ActiveOnly"/>.
/// </summary>
public sealed record ListMenuItems(Guid? CategoryId = null, bool ActiveOnly = false, int PageSize = 0, string PageToken = "")
    : IAppQuery<Page<MenuItemView>>, IAnyBranchRequest
{
    static string IAppQuery<Page<MenuItemView>>.Name => "operations.menu.items";

    internal string Scope => $"menu-items-v1:{CategoryId?.ToString("D") ?? "*"}:{(ActiveOnly ? "active" : "all")}";
}

/// <summary>The company's modifier groups by name with all their modifiers, a page of groups at a time.</summary>
public sealed record ListModifierGroups(bool ActiveOnly = false, int PageSize = 0, string PageToken = "")
    : IAppQuery<Page<ModifierGroupView>>, IAnyBranchRequest
{
    static string IAppQuery<Page<ModifierGroupView>>.Name => "operations.menu.modifier_groups";

    internal string Scope => $"modifier-groups-v1:{(ActiveOnly ? "active" : "all")}";
}

internal sealed class ListMenuItemsValidator : AbstractValidator<ListMenuItems>
{
    public ListMenuItemsValidator() =>
        RuleFor(x => x).Must(x => NamePages.Valid(x.PageSize, x.PageToken, x.Scope)).WithMessage("a page size of 1 to 200 and a token of this list");
}

internal sealed class ListModifierGroupsValidator : AbstractValidator<ListModifierGroups>
{
    public ListModifierGroupsValidator() =>
        RuleFor(x => x).Must(x => NamePages.Valid(x.PageSize, x.PageToken, x.Scope)).WithMessage("a page size of 1 to 200 and a token of this list");
}

internal sealed class ListMenuItemsAuthorizer(IAccessControl access, DatabaseSession session) : IRequestAuthorizer<ListMenuItems>
{
    // Company master data, as GetMenu: read by its holders at any active branch.
    public ValueTask AuthorizeAsync(ListMenuItems request, OperationContext context, CancellationToken cancellationToken) =>
        OperationsAccess.RequireAtActiveBranchAsync(access, session, context, OperationsPermissions.MenuRead, cancellationToken);
}

internal sealed class ListModifierGroupsAuthorizer(IAccessControl access, DatabaseSession session) : IRequestAuthorizer<ListModifierGroups>
{
    public ValueTask AuthorizeAsync(ListModifierGroups request, OperationContext context, CancellationToken cancellationToken) =>
        OperationsAccess.RequireAtActiveBranchAsync(access, session, context, OperationsPermissions.MenuRead, cancellationToken);
}

internal sealed class ListMenuItemsHandler(DatabaseSession session) : IQueryHandler<ListMenuItems, Page<MenuItemView>>
{
    public async ValueTask<Page<MenuItemView>> Handle(ListMenuItems query, CancellationToken cancellationToken)
    {
        var size = NamePages.Size(query.PageSize);
        var db = session.Db<OperationsDbContext>();
        var items = db.Set<ItemRow>().AsNoTracking();
        if (query.CategoryId is { } category)
        {
            items = items.Where(x => x.CategoryId == category);
        }
        if (query.ActiveOnly)
        {
            items = items.Where(x => x.Status == MenuStatus.Active);
        }
        if (NamePages.After(query.PageToken, query.Scope) is { } after)
        {
            var (name, id) = (after.SortKey, after.TieBreaker);
            items = items.Where(x => EF.Functions.GreaterThan(ValueTuple.Create(x.Name, x.Id), ValueTuple.Create(name, id)));
        }
        var rows = await items.OrderBy(x => x.Name).ThenBy(x => x.Id).Take(size.FetchLimit).ToListAsync(cancellationToken).ConfigureAwait(false);
        var ids = rows.Select(x => x.Id).ToList();
        var variants = (await db.Set<VariantRow>().AsNoTracking().Where(x => ids.Contains(x.ItemId)).ToListAsync(cancellationToken).ConfigureAwait(false))
            .ToLookup(x => x.ItemId);
        var attached = (await db.Set<ItemModifierGroupRow>().AsNoTracking().Where(x => ids.Contains(x.ItemId)).ToListAsync(cancellationToken)
            .ConfigureAwait(false)).ToLookup(x => x.ItemId);
        return NamePages.Of(rows, size, x => x.Name, x => x.Id, query.Scope,
            item => MenuViews.Of(item, variants[item.Id], attached[item.Id]));
    }
}

internal sealed class ListModifierGroupsHandler(DatabaseSession session) : IQueryHandler<ListModifierGroups, Page<ModifierGroupView>>
{
    public async ValueTask<Page<ModifierGroupView>> Handle(ListModifierGroups query, CancellationToken cancellationToken)
    {
        var size = NamePages.Size(query.PageSize);
        var db = session.Db<OperationsDbContext>();
        var groups = db.Set<ModifierGroupRow>().AsNoTracking();
        if (query.ActiveOnly)
        {
            groups = groups.Where(x => x.Status == MenuStatus.Active);
        }
        if (NamePages.After(query.PageToken, query.Scope) is { } after)
        {
            var (name, id) = (after.SortKey, after.TieBreaker);
            groups = groups.Where(x => EF.Functions.GreaterThan(ValueTuple.Create(x.Name, x.Id), ValueTuple.Create(name, id)));
        }
        var rows = await groups.OrderBy(x => x.Name).ThenBy(x => x.Id).Take(size.FetchLimit).ToListAsync(cancellationToken).ConfigureAwait(false);
        var ids = rows.Select(x => x.Id).ToList();
        var modifiers = (await db.Set<ModifierRow>().AsNoTracking().Where(x => ids.Contains(x.GroupId)).ToListAsync(cancellationToken).ConfigureAwait(false))
            .ToLookup(x => x.GroupId);
        return NamePages.Of(rows, size, x => x.Name, x => x.Id, query.Scope, group => MenuViews.Of(group, modifiers[group.Id]));
    }
}
