using FluentValidation;
using Mediator;
using Vietstar.Application;
using Vietstar.Database;
using Vietstar.Database.Pipeline;
using Vietstar.SharedKernel;

namespace Vietstar.Operations.Recipes.Features;

/// <summary>
/// Publishes a new version of a variant's company recipe (US-POS-013, BR-POS-031 to 034): at least one line, each a
/// quantity above zero in a unit of the ingredient's dimension, for a set of service modes (PBD-10). Versions are
/// immutable.
/// </summary>
public sealed record PublishRecipe(Guid VariantId, IReadOnlyList<RecipeLineInput> Lines, string? IdempotencyKey = null)
    : IAppCommand<RecipeView>, IIdempotentCommand, ICompanyRequest
{
    static string IAppCommand<RecipeView>.Name => "operations.recipe.publish";

    string? IIdempotentCommand.IdempotencyKey => string.IsNullOrEmpty(IdempotencyKey) ? null : IdempotencyKey;

    public byte[] CanonicalRequest() => RecipePublishing.Lines(CanonicalJson.Array().Text(VariantId.ToString("D")), Lines).EndArray().ToUtf8Bytes();
}

/// <summary>Publishes a new version of a modifier's company recipe (US-POS-014); a modifier without one consumes nothing.</summary>
public sealed record PublishModifierRecipe(Guid ModifierId, IReadOnlyList<RecipeLineInput> Lines, string? IdempotencyKey = null)
    : IAppCommand<RecipeView>, IIdempotentCommand, ICompanyRequest
{
    static string IAppCommand<RecipeView>.Name => "operations.recipe.publish_modifier";

    string? IIdempotentCommand.IdempotencyKey => string.IsNullOrEmpty(IdempotencyKey) ? null : IdempotencyKey;

    public byte[] CanonicalRequest() => RecipePublishing.Lines(CanonicalJson.Array().Text(ModifierId.ToString("D")), Lines).EndArray().ToUtf8Bytes();
}

internal sealed class PublishRecipeValidator : AbstractValidator<PublishRecipe>
{
    public PublishRecipeValidator() => RuleFor(x => x.Lines).Must(RecipePublishing.Valid).WithMessage(RecipePublishing.Rules);
}

internal sealed class PublishModifierRecipeValidator : AbstractValidator<PublishModifierRecipe>
{
    public PublishModifierRecipeValidator() => RuleFor(x => x.Lines).Must(RecipePublishing.Valid).WithMessage(RecipePublishing.Rules);
}

internal sealed class PublishRecipeAuthorizer(IAccessControl access) : IRequestAuthorizer<PublishRecipe>
{
    public ValueTask AuthorizeAsync(PublishRecipe request, OperationContext context, CancellationToken cancellationToken) =>
        OperationsAccess.RequireCompanyAsync(access, context, OperationsPermissions.RecipesManage, GrantLock.Shared, cancellationToken);
}

internal sealed class PublishModifierRecipeAuthorizer(IAccessControl access) : IRequestAuthorizer<PublishModifierRecipe>
{
    public ValueTask AuthorizeAsync(PublishModifierRecipe request, OperationContext context, CancellationToken cancellationToken) =>
        OperationsAccess.RequireCompanyAsync(access, context, OperationsPermissions.RecipesManage, GrantLock.Shared, cancellationToken);
}

internal sealed class PublishRecipeHandler(DatabaseSession session, AuditLog audit, IRequestContext request, IClock clock)
    : ICommandHandler<PublishRecipe, RecipeView>
{
    public async ValueTask<RecipeView> Handle(PublishRecipe command, CancellationToken cancellationToken)
    {
        var subject = RecipeSubject.Variant(command.VariantId);
        await RecipePublishing.LockAsync(session, subject, cancellationToken).ConfigureAwait(false);
        var (view, entry) = await RecipePublishing.PublishAsync(session, OperationsAccess.Staff(request.Current), clock.UtcNow, subject, null, command.Lines, cancellationToken)
            .ConfigureAwait(false);
        await audit.AppendAsync(entry, cancellationToken).ConfigureAwait(false);
        return view;
    }
}

internal sealed class PublishModifierRecipeHandler(DatabaseSession session, AuditLog audit, IRequestContext request, IClock clock)
    : ICommandHandler<PublishModifierRecipe, RecipeView>
{
    public async ValueTask<RecipeView> Handle(PublishModifierRecipe command, CancellationToken cancellationToken)
    {
        var subject = RecipeSubject.Modifier(command.ModifierId);
        await RecipePublishing.LockAsync(session, subject, cancellationToken).ConfigureAwait(false);
        var (view, entry) = await RecipePublishing.PublishAsync(session, OperationsAccess.Staff(request.Current), clock.UtcNow, subject, null, command.Lines, cancellationToken)
            .ConfigureAwait(false);
        await audit.AppendAsync(entry, cancellationToken).ConfigureAwait(false);
        return view;
    }
}
