using FluentValidation;
using Mediator;
using Microsoft.EntityFrameworkCore;
using Vietstar.Application;
using Vietstar.Database;
using Vietstar.Database.Pipeline;
using Vietstar.Operations.Inventory;
using Vietstar.Operations.Menu;
using Vietstar.Operations.Persistence;
using Vietstar.Operations.Recipes.Persistence;
using Vietstar.SharedKernel;

namespace Vietstar.Operations.Recipes.Features;

/// <summary>
/// Publishes a new version of a variant's company recipe (US-POS-013, BR-POS-031 to 034): at least one line, each
/// ingredient once, a quantity above zero in a unit of the ingredient's dimension. Versions are immutable.
/// </summary>
public sealed record PublishRecipe(Guid VariantId, IReadOnlyList<RecipeLineInput> Lines, string? IdempotencyKey = null)
    : IAppCommand<RecipeView>, IIdempotentCommand, ICompanyRequest
{
    static string IAppCommand<RecipeView>.Name => "operations.recipe.publish";

    string? IIdempotentCommand.IdempotencyKey => string.IsNullOrEmpty(IdempotencyKey) ? null : IdempotencyKey;

    public byte[] CanonicalRequest()
    {
        var json = CanonicalJson.Array().Text(VariantId.ToString("D")).BeginArray();
        foreach (var line in Lines)
        {
            json.BeginArray().Text(line.IngredientId.ToString("D")).Number(line.QuantityMilli).Text(line.Unit.Code()).EndArray();
        }
        return json.EndArray().EndArray().ToUtf8Bytes();
    }
}

internal sealed class PublishRecipeValidator : AbstractValidator<PublishRecipe>
{
    public PublishRecipeValidator()
    {
        RuleFor(x => x.Lines).NotNull().Must(lines => lines.Count is >= 1 and <= 50).WithMessage("a recipe has one to fifty lines");
        RuleForEach(x => x.Lines).Must(line => line is not null && line.QuantityMilli is > 0 and <= 1_000_000_000 && Enum.IsDefined(line.Unit));
        RuleFor(x => x.Lines).Must(lines => lines.Select(l => l?.IngredientId).Distinct().Count() == lines.Count)
            .When(x => x.Lines is not null).WithMessage("each ingredient appears once");
    }
}

internal sealed class PublishRecipeAuthorizer(IAccessControl access) : IRequestAuthorizer<PublishRecipe>
{
    public ValueTask AuthorizeAsync(PublishRecipe request, OperationContext context, CancellationToken cancellationToken) =>
        OperationsAccess.RequireCompanyAsync(access, context, OperationsPermissions.RecipesManage, GrantLock.Shared, cancellationToken);
}

internal sealed class PublishRecipeHandler(DatabaseSession session, AuditLog audit, IRequestContext request, IClock clock)
    : ICommandHandler<PublishRecipe, RecipeView>
{
    public async ValueTask<RecipeView> Handle(PublishRecipe command, CancellationToken cancellationToken)
    {
        // Locking the variant numbers its versions one at a time.
        await MenuCatalog.LockVariantAsync(session, command.VariantId, cancellationToken).ConfigureAwait(false);
        var ingredients = await IngredientCatalog.FindAsync(session, [.. command.Lines.Select(l => l.IngredientId)], cancellationToken).ConfigureAwait(false);
        var lines = command.Lines.Select(line =>
        {
            var ingredient = ingredients.GetValueOrDefault(line.IngredientId);
            if (ingredient is not { Active: true })
            {
                throw new VietstarException(ErrorCode.InvalidInput, "unknown or inactive ingredient");
            }
            return (Ingredient: ingredient, Quantity: Quantity.FromEntered(line.QuantityMilli, line.Unit, ingredient.BaseUnit));
        }).ToList();

        var db = session.Db<OperationsDbContext>();
        var current = await db.Set<RecipeRow>().Where(x => x.VariantId == command.VariantId)
            .MaxAsync(x => (int?)x.Version, cancellationToken).ConfigureAwait(false);
        var recipe = new RecipeRow
        {
            Id = UuidV7.New(),
            VariantId = command.VariantId,
            Version = (current ?? 0) + 1,
            PublishedAt = clock.UtcNow,
            PublishedBy = OperationsAccess.Staff(request.Current),
        };
        db.Add(recipe);
        db.AddRange(lines.Select((line, i) => new RecipeLineRow
        {
            RecipeId = recipe.Id,
            LineNo = i + 1,
            IngredientId = line.Ingredient.Id,
            Quantity = line.Quantity.Value,
        }));
        await db.SaveChangesAsync(cancellationToken).ConfigureAwait(false);
        await audit.AppendAsync(new AuditEntry("operations.recipe.published", "operations.recipe", recipe.Id)
        {
            Detail = new RecipePublishedDetail(recipe.VariantId, new(recipe.Version - 1, recipe.Version), lines.Count),
        }, cancellationToken).ConfigureAwait(false);
        return new RecipeView(recipe.Id, recipe.VariantId, recipe.Version, recipe.PublishedAt,
            [.. lines.Select(l => new RecipeLineView(l.Ingredient.Id, l.Ingredient.Name, l.Ingredient.BaseUnit, l.Quantity.Milli))]);
    }
}

/// <summary>Audit detail of a recipe version: the variant, the version before and after (0 for the first) and its lines (ADR 0015).</summary>
public sealed record RecipePublishedDetail(Guid VariantId, Change<int> Version, int Lines) : IAuditDetail;
