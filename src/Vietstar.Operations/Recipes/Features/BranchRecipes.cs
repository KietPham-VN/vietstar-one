using FluentValidation;
using Mediator;
using Microsoft.EntityFrameworkCore;
using Vietstar.Application;
using Vietstar.Database;
using Vietstar.Database.Pipeline;
using Vietstar.Operations.Branches;
using Vietstar.Operations.Persistence;
using Vietstar.Operations.Recipes.Persistence;
using Vietstar.SharedKernel;

namespace Vietstar.Operations.Recipes.Features;

// US-POS-015, PBD-01: a branch keeps its own recipe of a variant or a modifier only where it differs from the company
// one. Its versions are numbered apart; withdrawing the current one returns the branch to the company recipe.

/// <summary>Publishes a new version of the branch's own recipe; a variant needs its company recipe first.</summary>
public sealed record PublishBranchRecipe(Guid BranchId, RecipeSubject Subject, IReadOnlyList<RecipeLineInput> Lines, string? IdempotencyKey = null)
    : IAppCommand<RecipeView>, IIdempotentCommand, IBranchRequest
{
    static string IAppCommand<RecipeView>.Name => "operations.recipe.publish_branch";

    string? IIdempotentCommand.IdempotencyKey => string.IsNullOrEmpty(IdempotencyKey) ? null : IdempotencyKey;

    public byte[] CanonicalRequest() => RecipePublishing.Lines(
        CanonicalJson.Array().Text(BranchId.ToString("D")).Text(Subject.VariantId?.ToString("D") ?? string.Empty).Text(Subject.ModifierId?.ToString("D") ?? string.Empty),
        Lines).EndArray().ToUtf8Bytes();
}

/// <summary>Withdraws the branch's current recipe of the subject, named by its version; the company recipe applies again.</summary>
public sealed record WithdrawBranchRecipe(Guid BranchId, RecipeSubject Subject, int ExpectedVersion, string? IdempotencyKey = null)
    : IAppCommand<RecipeView>, IIdempotentCommand, IBranchRequest
{
    static string IAppCommand<RecipeView>.Name => "operations.recipe.withdraw_branch";

    string? IIdempotentCommand.IdempotencyKey => string.IsNullOrEmpty(IdempotencyKey) ? null : IdempotencyKey;

    public byte[] CanonicalRequest() => CanonicalJson.Array().Text(BranchId.ToString("D")).Text(Subject.VariantId?.ToString("D") ?? string.Empty)
        .Text(Subject.ModifierId?.ToString("D") ?? string.Empty).Number(ExpectedVersion).EndArray().ToUtf8Bytes();
}

/// <summary>The branch's own versions of the subject, newest first, and the recipe that applies at the branch now.</summary>
public sealed record GetBranchRecipe(Guid BranchId, RecipeSubject Subject) : IAppQuery<RecipeHistoryView>, IBranchRequest
{
    static string IAppQuery<RecipeHistoryView>.Name => "operations.recipe.branch";
}

internal sealed class PublishBranchRecipeValidator : AbstractValidator<PublishBranchRecipe>
{
    public PublishBranchRecipeValidator()
    {
        RuleFor(x => x.Subject).Must(s => s is { IsValid: true }).WithMessage("a variant or a modifier");
        RuleFor(x => x.Lines).Must(RecipePublishing.Valid).WithMessage(RecipePublishing.Rules);
    }
}

internal sealed class WithdrawBranchRecipeValidator : AbstractValidator<WithdrawBranchRecipe>
{
    public WithdrawBranchRecipeValidator()
    {
        RuleFor(x => x.Subject).Must(s => s is { IsValid: true }).WithMessage("a variant or a modifier");
        RuleFor(x => x.ExpectedVersion).GreaterThan(0);
    }
}

internal sealed class GetBranchRecipeValidator : AbstractValidator<GetBranchRecipe>
{
    public GetBranchRecipeValidator() => RuleFor(x => x.Subject).Must(s => s is { IsValid: true }).WithMessage("a variant or a modifier");
}

internal sealed class PublishBranchRecipeAuthorizer(IAccessControl access) : IRequestAuthorizer<PublishBranchRecipe>
{
    public ValueTask AuthorizeAsync(PublishBranchRecipe request, OperationContext context, CancellationToken cancellationToken) =>
        OperationsAccess.RequireAtBranchAsync(access, context, OperationsPermissions.RecipesManage, request.BranchId, GrantLock.Shared, cancellationToken);
}

internal sealed class WithdrawBranchRecipeAuthorizer(IAccessControl access) : IRequestAuthorizer<WithdrawBranchRecipe>
{
    public ValueTask AuthorizeAsync(WithdrawBranchRecipe request, OperationContext context, CancellationToken cancellationToken) =>
        OperationsAccess.RequireAtBranchAsync(access, context, OperationsPermissions.RecipesManage, request.BranchId, GrantLock.Shared, cancellationToken);
}

internal sealed class GetBranchRecipeAuthorizer(IAccessControl access) : IRequestAuthorizer<GetBranchRecipe>
{
    public ValueTask AuthorizeAsync(GetBranchRecipe request, OperationContext context, CancellationToken cancellationToken) =>
        OperationsAccess.RequireAtBranchAsync(access, context, OperationsPermissions.RecipesRead, request.BranchId, GrantLock.None, cancellationToken);
}

internal sealed class PublishBranchRecipeHandler(DatabaseSession session, AuditLog audit, IRequestContext request, IClock clock)
    : ICommandHandler<PublishBranchRecipe, RecipeView>
{
    public async ValueTask<RecipeView> Handle(PublishBranchRecipe command, CancellationToken cancellationToken)
    {
        await BranchDirectory.RequireActiveAsync(session, command.BranchId, cancellationToken).ConfigureAwait(false);
        await RecipePublishing.LockAsync(session, command.Subject, cancellationToken).ConfigureAwait(false);
        if (command.Subject.VariantId is not null
            && await RecipeBook.LatestAsync(session, command.Subject, null, cancellationToken).ConfigureAwait(false) is null)
        {
            throw new VietstarException(ErrorCode.FailedPrecondition, "the variant has no company recipe to differ from");
        }
        var (view, entry) = await RecipePublishing.PublishAsync(session, OperationsAccess.Staff(request.Current), clock.UtcNow, command.Subject, command.BranchId,
            command.Lines, cancellationToken).ConfigureAwait(false);
        await audit.AppendAsync(entry, cancellationToken).ConfigureAwait(false);
        return view;
    }
}

internal sealed class WithdrawBranchRecipeHandler(DatabaseSession session, AuditLog audit, IRequestContext request, IClock clock)
    : ICommandHandler<WithdrawBranchRecipe, RecipeView>
{
    public async ValueTask<RecipeView> Handle(WithdrawBranchRecipe command, CancellationToken cancellationToken)
    {
        await BranchDirectory.RequireActiveAsync(session, command.BranchId, cancellationToken).ConfigureAwait(false);
        await RecipePublishing.LockAsync(session, command.Subject, cancellationToken).ConfigureAwait(false);
        var latest = await RecipeBook.LatestAsync(session, command.Subject, command.BranchId, cancellationToken).ConfigureAwait(false);
        if (latest is not { WithdrawnAt: null })
        {
            throw new VietstarException(ErrorCode.FailedPrecondition, "the branch has no recipe of its own to withdraw");
        }
        if (latest.Version != command.ExpectedVersion)
        {
            throw new VietstarException(ErrorCode.ConcurrencyConflict);
        }
        var db = session.Db<OperationsDbContext>();
        var row = await db.Set<RecipeRow>().SingleAsync(x => x.Id == latest.Id, cancellationToken).ConfigureAwait(false);
        (row.WithdrawnAt, row.WithdrawnBy) = (clock.UtcNow, OperationsAccess.Staff(request.Current));
        await db.SaveChangesAsync(cancellationToken).ConfigureAwait(false);
        await audit.AppendAsync(new AuditEntry("operations.recipe.withdrawn", "operations.recipe", row.Id)
        {
            BranchId = command.BranchId,
            Detail = new RecipeWithdrawnDetail(row.VariantId, row.ModifierId, row.Version),
        }, cancellationToken).ConfigureAwait(false);
        return (await RecipeBook.ViewsAsync(session, [row], cancellationToken).ConfigureAwait(false))[0];
    }
}

internal sealed class GetBranchRecipeHandler(DatabaseSession session) : IQueryHandler<GetBranchRecipe, RecipeHistoryView>
{
    public async ValueTask<RecipeHistoryView> Handle(GetBranchRecipe query, CancellationToken cancellationToken)
    {
        var own = await RecipeBook.HistoryAsync(session, query.Subject, query.BranchId, cancellationToken).ConfigureAwait(false);
        var effective = await RecipeBook.EffectiveAsync(session, query.Subject, query.BranchId, cancellationToken).ConfigureAwait(false);
        var views = await RecipeBook.ViewsAsync(session, effective is null || own.Any(r => r.Id == effective.Id) ? own : [.. own, effective], cancellationToken)
            .ConfigureAwait(false);
        return new RecipeHistoryView([.. views.Take(own.Count)], effective is null ? null : views.Single(v => v.Id == effective.Id));
    }
}
