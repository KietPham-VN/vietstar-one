using Mediator;
using Vietstar.Application;
using Vietstar.Database;
using Vietstar.Operations.Branches;
using Vietstar.Operations.Recipes;
using Vietstar.SharedKernel;

namespace Vietstar.Operations.Menu.Features;

/// <summary>The branch's POS menu: only what is sellable there now, grouped by active category (AC-US-POS-010-01).</summary>
public sealed record GetBranchMenu(Guid BranchId) : IAppQuery<BranchMenuView>, IBranchRequest
{
    static string IAppQuery<BranchMenuView>.Name => "operations.branch_menu.get";
}

internal sealed class GetBranchMenuAuthorizer(IAccessControl access) : IRequestAuthorizer<GetBranchMenu>
{
    public ValueTask AuthorizeAsync(GetBranchMenu request, OperationContext context, CancellationToken cancellationToken) =>
        OperationsAccess.RequireAtBranchAsync(access, context, OperationsPermissions.MenuRead, request.BranchId, GrantLock.None, cancellationToken);
}

internal sealed class GetBranchMenuHandler(DatabaseSession session) : IQueryHandler<GetBranchMenu, BranchMenuView>
{
    public async ValueTask<BranchMenuView> Handle(GetBranchMenu query, CancellationToken cancellationToken)
    {
        await BranchDirectory.RequireExistingAsync(session, query.BranchId, cancellationToken).ConfigureAwait(false);
        return await BranchMenus.LoadAsync(session, query.BranchId, cancellationToken).ConfigureAwait(false);
    }
}

internal static class BranchMenus
{
    public static async Task<BranchMenuView> LoadAsync(DatabaseSession session, Guid branch, CancellationToken cancellationToken)
    {
        var rows = new List<(Guid CategoryId, string Category, Guid ItemId, string Item, Guid VariantId, string Variant, long Price)>();
        await using (var command = session.Sql(
            """
            SELECT c.id, c.name, i.id, i.name, v.id, v.name, v.default_price
            FROM operations_branch_menu_items b
            JOIN operations_menu_items i ON i.id = b.item_id AND i.status = 'active'
            JOIN operations_menu_categories c ON c.id = i.category_id AND c.status = 'active'
            JOIN operations_menu_variants v ON v.item_id = i.id AND v.status = 'active'
            WHERE b.branch_id = $1
            ORDER BY c.position, c.id, i.name, i.id, v.position
            """).With(branch))
        {
            await using var reader = await command.ExecuteReaderAsync(cancellationToken).ConfigureAwait(false);
            while (await reader.ReadAsync(cancellationToken).ConfigureAwait(false))
            {
                rows.Add((reader.GetGuid(0), reader.GetString(1), reader.GetGuid(2), reader.GetString(3), reader.GetGuid(4), reader.GetString(5), reader.GetInt64(6)));
            }
        }
        var withRecipe = await RecipeBook.VariantsWithRecipeAsync(session, [.. rows.Select(r => r.VariantId)], cancellationToken).ConfigureAwait(false);
        var sellable = rows.Where(r => withRecipe.Contains(r.VariantId)).ToList();
        var categories = sellable
            .GroupBy(r => (r.CategoryId, r.Category))
            .Select(c => new BranchMenuCategory(c.Key.CategoryId, c.Key.Category,
            [
                .. c.GroupBy(r => (r.ItemId, r.Item))
                    .Select(i => new BranchMenuItem(i.Key.ItemId, i.Key.Item, [.. i.Select(v => new BranchMenuVariant(v.VariantId, v.Variant, v.Price))])),
            ]))
            .ToList();
        return new BranchMenuView(branch, categories);
    }
}
