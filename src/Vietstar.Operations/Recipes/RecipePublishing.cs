using Vietstar.Application;
using Vietstar.Database;
using Vietstar.Database.Pipeline;
using Vietstar.Operations.Inventory;
using Vietstar.Operations.Menu;
using Vietstar.Operations.Persistence;
using Vietstar.Operations.Recipes.Persistence;
using Vietstar.SharedKernel;

namespace Vietstar.Operations.Recipes;

/// <summary>Audit detail of a recipe version: its subject, its scope (no branch for the company), the version before and after (0 for the first) and its lines (ADR 0015).</summary>
public sealed record RecipePublishedDetail(Guid? VariantId, Guid? ModifierId, Guid? BranchId, Change<int> Version, int Lines) : IAuditDetail;

/// <summary>Audit detail of a withdrawn branch recipe.</summary>
public sealed record RecipeWithdrawnDetail(Guid? VariantId, Guid? ModifierId, int Version) : IAuditDetail;

/// <summary>The rules every recipe version follows (BR-POS-031 to 034) and how one is written.</summary>
internal static class RecipePublishing
{
    /// <summary>
    /// One to fifty lines with a quantity above zero in a defined unit and a valid set of service modes; an ingredient
    /// appears twice only with disjoint sets, so no order line consumes it twice from one recipe (AC-US-POS-013-06).
    /// </summary>
    public static bool Valid(IReadOnlyList<RecipeLineInput>? lines) =>
        lines is { Count: >= 1 and <= 50 }
        && lines.All(line => line is not null && line.QuantityMilli is > 0 and <= 1_000_000_000 && Enum.IsDefined(line.Unit) && line.Modes.IsValid())
        && Disjoint(lines);

    public const string Rules = "a recipe has one to fifty valid lines; an ingredient appears twice only for different service modes";

    /// <summary>The canonical form of the lines; a line for every service mode keeps the 06.1 form.</summary>
    public static CanonicalJson Lines(CanonicalJson json, IReadOnlyList<RecipeLineInput> lines)
    {
        json.BeginArray();
        foreach (var line in lines)
        {
            json.BeginArray().Text(line.IngredientId.ToString("D")).Number(line.QuantityMilli).Text(line.Unit.Code());
            if (line.Modes != ServiceModes.All)
            {
                json.Number((long)line.Modes);
            }
            json.EndArray();
        }
        return json.EndArray();
    }

    /// <summary>Locks the subject (variant or modifier), which numbers its versions one at a time; NOT_FOUND when it does not exist.</summary>
    public static Task LockAsync(DatabaseSession session, RecipeSubject subject, CancellationToken cancellationToken) =>
        subject.VariantId is { } variant
            ? MenuCatalog.LockVariantAsync(session, variant, cancellationToken)
            : RowLocks.ModifierAsync(session, subject.ModifierId!.Value, cancellationToken);

    /// <summary>
    /// Writes the next version of the subject in the scope; the subject is locked. The caller appends the returned
    /// audit record and answers with the view.
    /// </summary>
    public static async Task<(RecipeView View, AuditEntry Audit)> PublishAsync(
        DatabaseSession session, Guid staff, DateTimeOffset now, RecipeSubject subject, Guid? branch,
        IReadOnlyList<RecipeLineInput> input, CancellationToken cancellationToken)
    {
        var ingredients = await IngredientCatalog.FindAsync(session, [.. input.Select(l => l.IngredientId)], cancellationToken).ConfigureAwait(false);
        var lines = input.Select(line =>
        {
            var ingredient = ingredients.GetValueOrDefault(line.IngredientId);
            if (ingredient is not { Active: true })
            {
                throw new VietstarException(ErrorCode.InvalidInput, "unknown or inactive ingredient");
            }
            return (line.IngredientId, Quantity: Quantity.FromEntered(line.QuantityMilli, line.Unit, ingredient.BaseUnit), line.Modes);
        }).ToList();

        var previous = await RecipeBook.LatestAsync(session, subject, branch, cancellationToken).ConfigureAwait(false);
        var recipe = new RecipeRow
        {
            Id = UuidV7.New(),
            VariantId = subject.VariantId,
            ModifierId = subject.ModifierId,
            BranchId = branch,
            Version = (previous?.Version ?? 0) + 1,
            PublishedAt = now,
            PublishedBy = staff,
        };
        var db = session.Db<OperationsDbContext>();
        db.Add(recipe);
        db.AddRange(lines.Select((line, i) => new RecipeLineRow
        {
            RecipeId = recipe.Id,
            LineNo = i + 1,
            IngredientId = line.IngredientId,
            Quantity = line.Quantity.Value,
            ServiceModes = (short)line.Modes,
        }));
        await db.SaveChangesAsync(cancellationToken).ConfigureAwait(false);
        var audit = new AuditEntry("operations.recipe.published", "operations.recipe", recipe.Id)
        {
            BranchId = branch,
            Detail = new RecipePublishedDetail(recipe.VariantId, recipe.ModifierId, branch, new(recipe.Version - 1, recipe.Version), lines.Count),
        };
        return ((await RecipeBook.ViewsAsync(session, [recipe], cancellationToken).ConfigureAwait(false))[0], audit);
    }

    private static bool Disjoint(IReadOnlyList<RecipeLineInput> lines) =>
        lines.GroupBy(l => l.IngredientId).All(same =>
        {
            var seen = ServiceModes.None;
            foreach (var modes in same.Select(line => line.Modes))
            {
                if ((seen & modes) != ServiceModes.None)
                {
                    return false;
                }
                seen |= modes;
            }
            return true;
        });
}
