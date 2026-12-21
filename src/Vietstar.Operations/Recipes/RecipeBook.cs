using Microsoft.EntityFrameworkCore;
using Vietstar.Database;
using Vietstar.Operations.Inventory;
using Vietstar.Operations.Persistence;
using Vietstar.Operations.Recipes.Persistence;

namespace Vietstar.Operations.Recipes;

/// <summary>A recipe line as preparation reads it: the quantity per item in the base unit and its service modes.</summary>
internal sealed record RecipeUse(Guid IngredientId, Quantity Quantity, ServiceModes Modes);

/// <summary>The recipe version that applies and its lines.</summary>
internal sealed record CurrentRecipe(Guid Id, int Version, IReadOnlyList<RecipeUse> Lines);

/// <summary>
/// What other areas need of recipes, inside the caller's transaction (ADR 0012, point 3). The effective recipe of a
/// subject at a branch is the branch's latest version unless withdrawn, otherwise the company's latest (PBD-01,
/// BR-POS-033), resolved when preparation starts.
/// </summary>
internal static class RecipeBook
{
    /// <summary>The latest version of the subject in the scope (null for the company), withdrawn or not.</summary>
    public static Task<RecipeRow?> LatestAsync(DatabaseSession session, RecipeSubject subject, Guid? branch, CancellationToken cancellationToken) =>
        Versions(session, subject, branch).OrderByDescending(x => x.Version).FirstOrDefaultAsync(cancellationToken);

    /// <summary>The recipe that applies to the subject at the branch, or null when none does.</summary>
    public static async Task<RecipeRow?> EffectiveAsync(DatabaseSession session, RecipeSubject subject, Guid branch, CancellationToken cancellationToken)
    {
        var own = await LatestAsync(session, subject, branch, cancellationToken).ConfigureAwait(false);
        return own is { WithdrawnAt: null } ? own : await LatestAsync(session, subject, null, cancellationToken).ConfigureAwait(false);
    }

    /// <summary>
    /// The recipe that applies to each subject at the branch with its lines, in the order of the subjects; null where
    /// none applies. The rule is <see cref="EffectiveAsync"/>'s, applied to every subject from two statements: the
    /// latest branch and company versions of all of them, then the lines of the versions that apply.
    /// </summary>
    public static async Task<IReadOnlyList<CurrentRecipe?>> ApplyingAsync(
        DatabaseSession session, IReadOnlyList<RecipeSubject> subjects, Guid branch, CancellationToken cancellationToken)
    {
        var db = session.Db<OperationsDbContext>();
        var recipes = db.Set<RecipeRow>();
        var variants = subjects.Where(s => s.VariantId is not null).Select(s => s.VariantId!.Value).Distinct().ToList();
        var modifiers = subjects.Where(s => s.ModifierId is not null).Select(s => s.ModifierId!.Value).Distinct().ToList();
        var latest = await recipes.AsNoTracking()
            .Where(r => (r.BranchId == branch || r.BranchId == null)
                && ((r.ModifierId == null && r.VariantId != null && variants.Contains(r.VariantId.Value))
                    || (r.VariantId == null && r.ModifierId != null && modifiers.Contains(r.ModifierId.Value)))
                && !recipes.Any(n => n.VariantId == r.VariantId && n.ModifierId == r.ModifierId && n.BranchId == r.BranchId && n.Version > r.Version))
            .ToListAsync(cancellationToken).ConfigureAwait(false);
        var applying = subjects.Select(subject =>
        {
            var own = latest.SingleOrDefault(r => r.BranchId == branch && r.VariantId == subject.VariantId && r.ModifierId == subject.ModifierId);
            return own is { WithdrawnAt: null }
                ? own
                : latest.SingleOrDefault(r => r.BranchId is null && r.VariantId == subject.VariantId && r.ModifierId == subject.ModifierId);
        }).ToList();
        var ids = applying.Where(r => r is not null).Select(r => r!.Id).Distinct().ToList();
        var lines = ids.Count == 0
            ? Enumerable.Empty<RecipeLineRow>().ToLookup(x => x.RecipeId)
            : (await db.Set<RecipeLineRow>().AsNoTracking().Where(x => ids.Contains(x.RecipeId)).OrderBy(x => x.RecipeId).ThenBy(x => x.LineNo)
                .ToListAsync(cancellationToken).ConfigureAwait(false)).ToLookup(x => x.RecipeId);
        return [.. applying.Select(r => r is null ? null : new CurrentRecipe(r.Id, r.Version, [.. lines[r.Id].Select(Use)]))];
    }

    /// <summary>Whether a line of any version uses the ingredient.</summary>
    public static Task<bool> UseIngredientAsync(DatabaseSession session, Guid ingredient, CancellationToken cancellationToken) =>
        session.Db<OperationsDbContext>().Set<RecipeLineRow>().AnyAsync(x => x.IngredientId == ingredient, cancellationToken);

    /// <summary>
    /// The subjects and scopes whose current version uses the ingredient: the latest version of each, unless a branch
    /// withdrew it (BR-POS-029).
    /// </summary>
    public static async Task<List<(RecipeSubject Subject, Guid? BranchId)>> CurrentUsesAsync(DatabaseSession session, Guid ingredient, CancellationToken cancellationToken)
    {
        var db = session.Db<OperationsDbContext>();
        var recipes = db.Set<RecipeRow>();
        var current = await recipes.AsNoTracking()
            .Where(r => r.WithdrawnAt == null
                && db.Set<RecipeLineRow>().Any(l => l.RecipeId == r.Id && l.IngredientId == ingredient)
                && !recipes.Any(n => n.VariantId == r.VariantId && n.ModifierId == r.ModifierId && n.BranchId == r.BranchId && n.Version > r.Version))
            .Select(r => new { r.VariantId, r.ModifierId, r.BranchId })
            .ToListAsync(cancellationToken).ConfigureAwait(false);
        return [.. current.Select(r => (new RecipeSubject(r.VariantId, r.ModifierId), r.BranchId))];
    }

    /// <summary>Every version of the subject in the scope, newest first.</summary>
    public static Task<List<RecipeRow>> HistoryAsync(DatabaseSession session, RecipeSubject subject, Guid? branch, CancellationToken cancellationToken) =>
        Versions(session, subject, branch).OrderByDescending(x => x.Version).ToListAsync(cancellationToken);

    /// <summary>The lines of a version, in order.</summary>
    public static async Task<CurrentRecipe> LinesAsync(DatabaseSession session, RecipeRow recipe, CancellationToken cancellationToken)
    {
        var lines = await session.Db<OperationsDbContext>().Set<RecipeLineRow>().AsNoTracking().Where(x => x.RecipeId == recipe.Id).OrderBy(x => x.LineNo)
            .ToListAsync(cancellationToken).ConfigureAwait(false);
        return new CurrentRecipe(recipe.Id, recipe.Version, [.. lines.Select(Use)]);
    }

    private static RecipeUse Use(RecipeLineRow line) => new(line.IngredientId, Quantity.FromDecimal(line.Quantity), (ServiceModes)line.ServiceModes);

    /// <summary>The versions with their lines and ingredient names, in the order given.</summary>
    public static async Task<List<RecipeView>> ViewsAsync(DatabaseSession session, IReadOnlyList<RecipeRow> recipes, CancellationToken cancellationToken)
    {
        var ids = recipes.Select(r => r.Id).ToList();
        var lines = (await session.Db<OperationsDbContext>().Set<RecipeLineRow>().AsNoTracking().Where(x => ids.Contains(x.RecipeId))
            .OrderBy(x => x.RecipeId).ThenBy(x => x.LineNo).ToListAsync(cancellationToken).ConfigureAwait(false)).ToLookup(x => x.RecipeId);
        var ingredients = await IngredientCatalog.FindAsync(session, [.. lines.SelectMany(g => g).Select(l => l.IngredientId).Distinct()], cancellationToken)
            .ConfigureAwait(false);
        return [.. recipes.Select(r => new RecipeView(r.Id, r.VariantId, r.ModifierId, r.BranchId, r.Version, r.PublishedAt, r.WithdrawnAt,
            [.. lines[r.Id].Select(l => new RecipeLineView(l.IngredientId, ingredients[l.IngredientId].Name, ingredients[l.IngredientId].BaseUnit,
                Quantity.FromDecimal(l.Quantity).Milli, (ServiceModes)l.ServiceModes))]))];
    }

    /// <summary>
    /// Which of the variants have a company recipe. A branch recipe of a variant needs one, so this is also every
    /// variant with any recipe.
    /// </summary>
    public static async Task<HashSet<Guid>> VariantsWithRecipeAsync(
        DatabaseSession session, IReadOnlyCollection<Guid> variants, CancellationToken cancellationToken)
    {
        if (variants.Count == 0)
        {
            return [];
        }
        var found = await session.Db<OperationsDbContext>().Set<RecipeRow>()
            .Where(x => x.VariantId != null && variants.Contains(x.VariantId.Value) && x.BranchId == null)
            .Select(x => x.VariantId!.Value).Distinct().ToListAsync(cancellationToken).ConfigureAwait(false);
        return [.. found];
    }

    private static IQueryable<RecipeRow> Versions(DatabaseSession session, RecipeSubject subject, Guid? branch) =>
        session.Db<OperationsDbContext>().Set<RecipeRow>().AsNoTracking()
            .Where(x => x.VariantId == subject.VariantId && x.ModifierId == subject.ModifierId && x.BranchId == branch);
}
