using FluentValidation;
using Mediator;
using Vietstar.Application;
using Vietstar.Database;
using Vietstar.SharedKernel;

namespace Vietstar.Operations.Recipes.Features;

/// <summary>A variant's current company recipe; NOT_FOUND when it has none.</summary>
public sealed record GetRecipe(Guid VariantId) : IAppQuery<RecipeView>, IAnyBranchRequest
{
    static string IAppQuery<RecipeView>.Name => "operations.recipe.get";
}

/// <summary>Every company version of a variant's or a modifier's recipe, newest first, with the current one (US-POS-016).</summary>
public sealed record GetRecipeHistory(RecipeSubject Subject) : IAppQuery<RecipeHistoryView>, IAnyBranchRequest
{
    static string IAppQuery<RecipeHistoryView>.Name => "operations.recipe.history";
}

internal sealed class GetRecipeHistoryValidator : AbstractValidator<GetRecipeHistory>
{
    public GetRecipeHistoryValidator() => RuleFor(x => x.Subject).Must(s => s is { IsValid: true }).WithMessage("a variant or a modifier");
}

internal sealed class GetRecipeAuthorizer(IAccessControl access, DatabaseSession session) : IRequestAuthorizer<GetRecipe>
{
    // Company master data, the same for every branch: read by its holders at any active branch, managed at Global.
    public ValueTask AuthorizeAsync(GetRecipe request, OperationContext context, CancellationToken cancellationToken) =>
        OperationsAccess.RequireAtActiveBranchAsync(access, session, context, OperationsPermissions.RecipesRead, cancellationToken);
}

internal sealed class GetRecipeHistoryAuthorizer(IAccessControl access, DatabaseSession session) : IRequestAuthorizer<GetRecipeHistory>
{
    public ValueTask AuthorizeAsync(GetRecipeHistory request, OperationContext context, CancellationToken cancellationToken) =>
        OperationsAccess.RequireAtActiveBranchAsync(access, session, context, OperationsPermissions.RecipesRead, cancellationToken);
}

internal sealed class GetRecipeHandler(DatabaseSession session) : IQueryHandler<GetRecipe, RecipeView>
{
    public async ValueTask<RecipeView> Handle(GetRecipe query, CancellationToken cancellationToken)
    {
        var recipe = await RecipeBook.LatestAsync(session, RecipeSubject.Variant(query.VariantId), null, cancellationToken).ConfigureAwait(false)
            ?? throw new VietstarException(ErrorCode.NotFound);
        return (await RecipeBook.ViewsAsync(session, [recipe], cancellationToken).ConfigureAwait(false))[0];
    }
}

internal sealed class GetRecipeHistoryHandler(DatabaseSession session) : IQueryHandler<GetRecipeHistory, RecipeHistoryView>
{
    public async ValueTask<RecipeHistoryView> Handle(GetRecipeHistory query, CancellationToken cancellationToken)
    {
        var versions = await RecipeBook.ViewsAsync(session,
            await RecipeBook.HistoryAsync(session, query.Subject, null, cancellationToken).ConfigureAwait(false), cancellationToken).ConfigureAwait(false);
        return new RecipeHistoryView(versions, versions.FirstOrDefault());
    }
}
