using Mediator;
using Vietstar.Application;
using Vietstar.Database;
using Vietstar.Operations.Inventory;
using Vietstar.SharedKernel;

namespace Vietstar.Operations.Recipes.Features;

/// <summary>A variant's current company recipe; NOT_FOUND when it has none.</summary>
public sealed record GetRecipe(Guid VariantId) : IAppQuery<RecipeView>, IAnyBranchRequest
{
    static string IAppQuery<RecipeView>.Name => "operations.recipe.get";
}

internal sealed class GetRecipeAuthorizer(IAccessControl access, DatabaseSession session) : IRequestAuthorizer<GetRecipe>
{
    // Company master data, the same for every branch: read by its holders at any active branch, managed at Global.
    public ValueTask AuthorizeAsync(GetRecipe request, OperationContext context, CancellationToken cancellationToken) =>
        OperationsAccess.RequireAtActiveBranchAsync(access, session, context, OperationsPermissions.RecipesRead, cancellationToken);
}

internal sealed class GetRecipeHandler(DatabaseSession session) : IQueryHandler<GetRecipe, RecipeView>
{
    public async ValueTask<RecipeView> Handle(GetRecipe query, CancellationToken cancellationToken)
    {
        var recipe = await RecipeBook.CurrentAsync(session, query.VariantId, cancellationToken).ConfigureAwait(false)
            ?? throw new VietstarException(ErrorCode.NotFound);
        DateTimeOffset publishedAt;
        await using (var command = session.Sql("SELECT published_at FROM operations_recipes WHERE id = $1").With(recipe.Id))
        {
            await using var reader = await command.ExecuteReaderAsync(cancellationToken).ConfigureAwait(false);
            await reader.ReadAsync(cancellationToken).ConfigureAwait(false);
            publishedAt = reader.GetFieldValue<DateTimeOffset>(0);
        }
        var ingredients = await IngredientCatalog.FindAsync(session, [.. recipe.Lines.Select(l => l.IngredientId)], cancellationToken).ConfigureAwait(false);
        return new RecipeView(recipe.Id, query.VariantId, recipe.Version, publishedAt,
        [
            .. recipe.Lines.Select(l => new RecipeLineView(l.IngredientId, ingredients[l.IngredientId].Name, ingredients[l.IngredientId].BaseUnit, l.Quantity.Milli)),
        ]);
    }
}
