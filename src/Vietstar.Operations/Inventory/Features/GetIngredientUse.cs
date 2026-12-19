using Mediator;
using Microsoft.EntityFrameworkCore;
using Vietstar.Application;
using Vietstar.Database;
using Vietstar.Operations.Inventory.Persistence;
using Vietstar.Operations.Persistence;
using Vietstar.SharedKernel;

namespace Vietstar.Operations.Inventory.Features;

/// <summary>
/// Where an ingredient is used: whether anything locks its base unit (BR-POS-027) and the current recipe versions that
/// keep it active (BR-POS-029), so a screen can name them before or after a refused deactivation (AC-US-POS-011-04).
/// </summary>
public sealed record IngredientUseView(bool Used, IReadOnlyList<string> CurrentRecipes)
{
    public bool Equals(IngredientUseView? other) =>
        other is not null && Used == other.Used && CurrentRecipes.SequenceEqual(other.CurrentRecipes);

    public override int GetHashCode() => HashCode.Combine(Used, CurrentRecipes.Count);
}

public sealed record GetIngredientUse(Guid IngredientId) : IAppQuery<IngredientUseView>, IAnyBranchRequest
{
    static string IAppQuery<IngredientUseView>.Name => "operations.ingredient.use";
}

internal sealed class GetIngredientUseAuthorizer(IAccessControl access, DatabaseSession session) : IRequestAuthorizer<GetIngredientUse>
{
    // Read like the ingredient list: company master data, by its holders at any active branch.
    public ValueTask AuthorizeAsync(GetIngredientUse request, OperationContext context, CancellationToken cancellationToken) =>
        OperationsAccess.RequireAtActiveBranchAsync(access, session, context, OperationsPermissions.IngredientsRead, cancellationToken);
}

internal sealed class GetIngredientUseHandler(DatabaseSession session) : IQueryHandler<GetIngredientUse, IngredientUseView>
{
    public async ValueTask<IngredientUseView> Handle(GetIngredientUse query, CancellationToken cancellationToken)
    {
        if (!await session.Db<OperationsDbContext>().Set<IngredientRow>().AnyAsync(x => x.Id == query.IngredientId, cancellationToken).ConfigureAwait(false))
        {
            throw new VietstarException(ErrorCode.NotFound);
        }
        return new IngredientUseView(
            await IngredientUse.AnyAsync(session, query.IngredientId, cancellationToken).ConfigureAwait(false),
            await IngredientUse.CurrentRecipesAsync(session, query.IngredientId, cancellationToken).ConfigureAwait(false));
    }
}
