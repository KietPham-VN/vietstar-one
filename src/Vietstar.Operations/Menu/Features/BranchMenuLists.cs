using FluentValidation;
using Mediator;
using Microsoft.EntityFrameworkCore;
using Vietstar.Application;
using Vietstar.Database;
using Vietstar.Operations.Branches;
using Vietstar.Operations.Menu.Persistence;
using Vietstar.Operations.Persistence;
using Vietstar.SharedKernel;

namespace Vietstar.Operations.Menu.Features;

/// <summary>
/// The items listed at a branch by name with its prices and sold-out marks (PBD-01), a page at a time (keyset,
/// <see cref="NamePages"/>), for its menu settings screen.
/// </summary>
public sealed record ListBranchMenuItems(Guid BranchId, int PageSize = 0, string PageToken = "") : IAppQuery<Page<BranchMenuListingView>>, IBranchRequest
{
    static string IAppQuery<Page<BranchMenuListingView>>.Name => "operations.branch_menu.items";

    internal string Scope => $"branch-menu-items-v1:{BranchId:D}";
}

/// <summary>
/// The active modifier groups offered with the items listed at a branch, by name, with their active modifiers and the
/// branch's sold-out marks (BR-POS-019), a page of groups at a time.
/// </summary>
public sealed record ListBranchModifierGroups(Guid BranchId, int PageSize = 0, string PageToken = "")
    : IAppQuery<Page<BranchMenuModifierGroup>>, IBranchRequest
{
    static string IAppQuery<Page<BranchMenuModifierGroup>>.Name => "operations.branch_menu.modifier_groups";

    internal string Scope => $"branch-modifier-groups-v1:{BranchId:D}";
}

internal sealed class ListBranchMenuItemsValidator : AbstractValidator<ListBranchMenuItems>
{
    public ListBranchMenuItemsValidator() =>
        RuleFor(x => x).Must(x => NamePages.Valid(x.PageSize, x.PageToken, x.Scope)).WithMessage("a page size of 1 to 200 and a token of this list");
}

internal sealed class ListBranchModifierGroupsValidator : AbstractValidator<ListBranchModifierGroups>
{
    public ListBranchModifierGroupsValidator() =>
        RuleFor(x => x).Must(x => NamePages.Valid(x.PageSize, x.PageToken, x.Scope)).WithMessage("a page size of 1 to 200 and a token of this list");
}

internal sealed class ListBranchMenuItemsAuthorizer(IAccessControl access) : IRequestAuthorizer<ListBranchMenuItems>
{
    public ValueTask AuthorizeAsync(ListBranchMenuItems request, OperationContext context, CancellationToken cancellationToken) =>
        OperationsAccess.RequireAtBranchAsync(access, context, OperationsPermissions.MenuRead, request.BranchId, GrantLock.None, cancellationToken);
}

internal sealed class ListBranchModifierGroupsAuthorizer(IAccessControl access) : IRequestAuthorizer<ListBranchModifierGroups>
{
    public ValueTask AuthorizeAsync(ListBranchModifierGroups request, OperationContext context, CancellationToken cancellationToken) =>
        OperationsAccess.RequireAtBranchAsync(access, context, OperationsPermissions.MenuRead, request.BranchId, GrantLock.None, cancellationToken);
}

internal sealed class ListBranchMenuItemsHandler(DatabaseSession session) : IQueryHandler<ListBranchMenuItems, Page<BranchMenuListingView>>
{
    public async ValueTask<Page<BranchMenuListingView>> Handle(ListBranchMenuItems query, CancellationToken cancellationToken)
    {
        await BranchDirectory.RequireExistingAsync(session, query.BranchId, cancellationToken).ConfigureAwait(false);
        var size = NamePages.Size(query.PageSize);
        var db = session.Db<OperationsDbContext>();
        // The branch filter comes from the authorized request; the token can only move along it.
        var listed =
            from l in db.Set<BranchItemRow>().AsNoTracking()
            join i in db.Set<ItemRow>().AsNoTracking() on l.ItemId equals i.Id
            join c in db.Set<CategoryRow>().AsNoTracking() on i.CategoryId equals c.Id
            where l.BranchId == query.BranchId
            select new { i.Id, i.Name, Category = c.Name, Active = i.Status == MenuStatus.Active, l.SoldOut };
        if (NamePages.After(query.PageToken, query.Scope) is { } after)
        {
            var (name, id) = (after.SortKey, after.TieBreaker);
            listed = listed.Where(x => EF.Functions.GreaterThan(ValueTuple.Create(x.Name, x.Id), ValueTuple.Create(name, id)));
        }
        var rows = await listed.OrderBy(x => x.Name).ThenBy(x => x.Id).Take(size.FetchLimit).ToListAsync(cancellationToken).ConfigureAwait(false);
        var ids = rows.Select(x => x.Id).ToList();
        var variants = (await db.Set<VariantRow>().AsNoTracking().Where(x => ids.Contains(x.ItemId)).ToListAsync(cancellationToken).ConfigureAwait(false))
            .ToLookup(x => x.ItemId);
        var variantIds = variants.SelectMany(x => x).Select(x => x.Id).ToList();
        var prices = await db.Set<BranchVariantPriceRow>().AsNoTracking()
            .Where(x => x.BranchId == query.BranchId && variantIds.Contains(x.VariantId))
            .ToDictionaryAsync(x => x.VariantId, x => x.Price, cancellationToken).ConfigureAwait(false);
        return NamePages.Of(rows, size, x => x.Name, x => x.Id, query.Scope, item => new BranchMenuListingView(
            item.Id, item.Name, item.Category, item.Active, item.SoldOut,
            [.. variants[item.Id].OrderBy(v => v.Position).Select(v => new BranchMenuListingSize(
                v.Id, v.Name, v.Status == MenuStatus.Active, v.DefaultPrice, prices.TryGetValue(v.Id, out var price) ? price : null))]));
    }
}

internal sealed class ListBranchModifierGroupsHandler(DatabaseSession session) : IQueryHandler<ListBranchModifierGroups, Page<BranchMenuModifierGroup>>
{
    public async ValueTask<Page<BranchMenuModifierGroup>> Handle(ListBranchModifierGroups query, CancellationToken cancellationToken)
    {
        await BranchDirectory.RequireExistingAsync(session, query.BranchId, cancellationToken).ConfigureAwait(false);
        var size = NamePages.Size(query.PageSize);
        var db = session.Db<OperationsDbContext>();
        var branch = query.BranchId;
        var groups = db.Set<ModifierGroupRow>().AsNoTracking().Where(g => g.Status == MenuStatus.Active
            && db.Set<ItemModifierGroupRow>().Any(a => a.GroupId == g.Id && db.Set<BranchItemRow>().Any(l => l.BranchId == branch && l.ItemId == a.ItemId)));
        if (NamePages.After(query.PageToken, query.Scope) is { } after)
        {
            var (name, id) = (after.SortKey, after.TieBreaker);
            groups = groups.Where(x => EF.Functions.GreaterThan(ValueTuple.Create(x.Name, x.Id), ValueTuple.Create(name, id)));
        }
        var rows = await groups.OrderBy(x => x.Name).ThenBy(x => x.Id).Take(size.FetchLimit).ToListAsync(cancellationToken).ConfigureAwait(false);
        var ids = rows.Select(x => x.Id).ToList();
        var modifiers = (await db.Set<ModifierRow>().AsNoTracking().Where(x => ids.Contains(x.GroupId) && x.Status == MenuStatus.Active)
            .ToListAsync(cancellationToken).ConfigureAwait(false)).ToLookup(x => x.GroupId);
        var modifierIds = modifiers.SelectMany(x => x).Select(x => x.Id).ToList();
        var soldOut = (await db.Set<BranchModifierRow>().AsNoTracking().Where(x => x.BranchId == branch && modifierIds.Contains(x.ModifierId))
            .Select(x => x.ModifierId).ToListAsync(cancellationToken).ConfigureAwait(false)).ToHashSet();
        return NamePages.Of(rows, size, x => x.Name, x => x.Id, query.Scope, g => new BranchMenuModifierGroup(
            g.Id, g.Name, g.MinSelected, g.MaxSelected,
            [.. modifiers[g.Id].OrderBy(m => m.Position).Select(m => new BranchMenuModifier(m.Id, m.Name, m.Price, soldOut.Contains(m.Id)))]));
    }
}
