using Microsoft.EntityFrameworkCore;
using Vietstar.Database;
using Vietstar.Operations.Inventory;
using Vietstar.Operations.Persistence;
using Vietstar.Operations.Recipes;
using Vietstar.Operations.Sales.Persistence;
using Vietstar.SharedKernel;

namespace Vietstar.Operations.Sales.Features;

internal static class PreparationStock
{
    public static async Task<int> ConsumeAsync(
        DatabaseSession session, Guid lineId, MovedLine moved, DateTimeOffset now, Guid barista, CancellationToken cancellationToken)
    {
        var db = session.Db<OperationsDbContext>();
        var modifiers = await db.Set<OrderLineModifierRow>().Where(x => x.OrderLineId == lineId).OrderBy(x => x.Position)
            .Select(x => x.ModifierId).ToListAsync(cancellationToken).ConfigureAwait(false);
        // The drink's recipe and its modifiers' are resolved together, not one subject at a time (PERF-019).
        var applying = await RecipeBook.ApplyingAsync(
            session, [RecipeSubject.Variant(moved.VariantId), .. modifiers.Select(RecipeSubject.Modifier)], moved.BranchId, cancellationToken)
            .ConfigureAwait(false);
        var variant = applying[0] ?? throw new VietstarException(ErrorCode.FailedPrecondition, "the variant has no recipe");
        await using (var stamp = session.Sql("UPDATE operations_order_lines SET recipe_id = $2 WHERE id = $1").With(lineId).With(variant.Id))
        {
            await stamp.ExecuteNonQueryAsync(cancellationToken).ConfigureAwait(false);
        }
        var mode = ServiceModeSets.OfOrder(await db.Set<OrderRow>().Where(x => x.Id == moved.OrderId).Select(x => x.ServiceMode)
            .SingleAsync(cancellationToken).ConfigureAwait(false));
        // A modifier without a recipe consumes nothing (AC-US-POS-014-02).
        var recipes = applying.OfType<CurrentRecipe>().ToList();
        var drafts = recipes.SelectMany(recipe => recipe.Lines.Where(line => (line.Modes & mode) != ServiceModes.None).Select(line =>
            new MovementDraft(moved.BranchId, line.IngredientId, StockMovementTypes.SaleConsumption, -line.Quantity.Times(moved.Quantity), "order",
                moved.OrderId, now, barista)
            {
                SourceLineId = lineId,
                RecipeId = recipe.Id,
            })).ToList();
        await StockLedger.PostAsync(session, drafts, now, cancellationToken).ConfigureAwait(false);
        return drafts.Count;
    }
}
