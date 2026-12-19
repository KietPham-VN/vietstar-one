using FluentValidation;
using Mediator;
using Microsoft.EntityFrameworkCore;
using Vietstar.Application;
using Vietstar.Database;
using Vietstar.Database.Pipeline;
using Vietstar.Operations.Inventory.Persistence;
using Vietstar.Operations.Persistence;
using Vietstar.SharedKernel;

namespace Vietstar.Operations.Inventory.Features;

/// <summary>
/// Renames an ingredient and sets its kind and base unit, from the version the caller read (US-POS-011). The base unit
/// cannot change once a stock movement, a recipe line or a pack unit uses the ingredient (BR-POS-027).
/// </summary>
public sealed record UpdateIngredient(Guid IngredientId, string Name, IngredientKind Kind, BaseUnit BaseUnit, long ExpectedVersion, string? IdempotencyKey = null)
    : IAppCommand<IngredientView>, IIdempotentCommand, ICompanyRequest
{
    static string IAppCommand<IngredientView>.Name => "operations.ingredient.update";

    string? IIdempotentCommand.IdempotencyKey => string.IsNullOrEmpty(IdempotencyKey) ? null : IdempotencyKey;

    public byte[] CanonicalRequest() => CanonicalJson.Array().Text(IngredientId.ToString("D")).Text(Name).Text(Kind.Code()).Text(BaseUnit.Code())
        .Number(ExpectedVersion).EndArray().ToUtf8Bytes();
}

/// <summary>
/// Deactivates or reactivates an ingredient (BR-POS-029). Deactivation is refused while a current recipe version uses
/// it, and the refusal names those recipes; balances and history stay readable.
/// </summary>
public sealed record SetIngredientActive(Guid IngredientId, bool Active, long ExpectedVersion, string? IdempotencyKey = null)
    : IAppCommand<IngredientView>, IIdempotentCommand, ICompanyRequest
{
    static string IAppCommand<IngredientView>.Name => "operations.ingredient.set_active";

    string? IIdempotentCommand.IdempotencyKey => string.IsNullOrEmpty(IdempotencyKey) ? null : IdempotencyKey;

    public byte[] CanonicalRequest() =>
        CanonicalJson.Array().Text(IngredientId.ToString("D")).Number(Active ? 1 : 0).Number(ExpectedVersion).EndArray().ToUtf8Bytes();
}

/// <summary>Audit detail of an ingredient edit: each changed value before and after.</summary>
public sealed record IngredientUpdatedDetail(Change<AuditText>? Name, Change<IngredientKind>? Kind, Change<BaseUnit>? BaseUnit) : IAuditDetail;

/// <summary>Audit detail of a status change.</summary>
public sealed record IngredientStatusDetail(Change<bool> Active) : IAuditDetail;

internal sealed class UpdateIngredientValidator : AbstractValidator<UpdateIngredient>
{
    public UpdateIngredientValidator()
    {
        RuleFor(x => x.Name).Must(name => Text.Fits(name, 80));
        RuleFor(x => x.Kind).IsInEnum();
        RuleFor(x => x.BaseUnit).IsInEnum();
        RuleFor(x => x.ExpectedVersion).GreaterThan(0);
    }
}

internal sealed class SetIngredientActiveValidator : AbstractValidator<SetIngredientActive>
{
    public SetIngredientActiveValidator() => RuleFor(x => x.ExpectedVersion).GreaterThan(0);
}

internal sealed class UpdateIngredientAuthorizer(IAccessControl access) : IRequestAuthorizer<UpdateIngredient>
{
    public ValueTask AuthorizeAsync(UpdateIngredient request, OperationContext context, CancellationToken cancellationToken) =>
        OperationsAccess.RequireCompanyAsync(access, context, OperationsPermissions.IngredientsManage, GrantLock.Shared, cancellationToken);
}

internal sealed class SetIngredientActiveAuthorizer(IAccessControl access) : IRequestAuthorizer<SetIngredientActive>
{
    public ValueTask AuthorizeAsync(SetIngredientActive request, OperationContext context, CancellationToken cancellationToken) =>
        OperationsAccess.RequireCompanyAsync(access, context, OperationsPermissions.IngredientsManage, GrantLock.Shared, cancellationToken);
}

internal sealed class UpdateIngredientHandler(DatabaseSession session, AuditLog audit, IClock clock) : ICommandHandler<UpdateIngredient, IngredientView>
{
    public async ValueTask<IngredientView> Handle(UpdateIngredient command, CancellationToken cancellationToken)
    {
        await RowLocks.IngredientAsync(session, command.IngredientId, command.ExpectedVersion, cancellationToken).ConfigureAwait(false);
        var db = session.Db<OperationsDbContext>();
        var row = await db.Set<IngredientRow>().SingleAsync(x => x.Id == command.IngredientId, cancellationToken).ConfigureAwait(false);
        var (name, kind, unit) = (command.Name.Trim(), command.Kind.Code(), command.BaseUnit.Code());
        if (row.BaseUnit != unit && await IngredientUse.AnyAsync(session, row.Id, cancellationToken).ConfigureAwait(false))
        {
            throw new VietstarException(ErrorCode.FailedPrecondition, "the base unit is in use by stock, recipes or pack units");
        }
        var detail = new IngredientUpdatedDetail(
            row.Name == name ? null : new(new(row.Name), new(name)),
            row.Kind == kind ? null : new(IngredientKinds.Parse(row.Kind), command.Kind),
            row.BaseUnit == unit ? null : new(Units.ParseBase(row.BaseUnit), command.BaseUnit));
        (row.Name, row.Kind, row.BaseUnit, row.Version, row.UpdatedAt) = (name, kind, unit, row.Version + 1, clock.UtcNow);
        try
        {
            await db.SaveChangesAsync(cancellationToken).ConfigureAwait(false);
        }
        catch (Exception error) when (DatabaseErrors.IsUniqueViolation(error, IngredientConfiguration.NameKey))
        {
            throw new VietstarException(ErrorCode.Conflict, "an ingredient with this name exists");
        }
        await audit.AppendAsync(new AuditEntry("operations.ingredient.updated", "operations.ingredient", row.Id) { Detail = detail }, cancellationToken)
            .ConfigureAwait(false);
        return await IngredientViews.LoadAsync(session, row.Id, cancellationToken).ConfigureAwait(false);
    }
}

internal sealed class SetIngredientActiveHandler(DatabaseSession session, AuditLog audit, IClock clock) : ICommandHandler<SetIngredientActive, IngredientView>
{
    public async ValueTask<IngredientView> Handle(SetIngredientActive command, CancellationToken cancellationToken)
    {
        await RowLocks.IngredientAsync(session, command.IngredientId, command.ExpectedVersion, cancellationToken).ConfigureAwait(false);
        var db = session.Db<OperationsDbContext>();
        var row = await db.Set<IngredientRow>().SingleAsync(x => x.Id == command.IngredientId, cancellationToken).ConfigureAwait(false);
        var active = row.Status == IngredientViews.Active;
        if (active == command.Active)
        {
            return await IngredientViews.LoadAsync(session, row.Id, cancellationToken).ConfigureAwait(false);
        }
        if (!command.Active)
        {
            var recipes = await IngredientUse.CurrentRecipesAsync(session, row.Id, cancellationToken).ConfigureAwait(false);
            if (recipes.Count > 0)
            {
                throw new VietstarException(ErrorCode.FailedPrecondition, $"used by current recipes: {string.Join(", ", recipes)}");
            }
        }
        (row.Status, row.Version, row.UpdatedAt) = (command.Active ? IngredientViews.Active : IngredientViews.Inactive, row.Version + 1, clock.UtcNow);
        await db.SaveChangesAsync(cancellationToken).ConfigureAwait(false);
        await audit.AppendAsync(new AuditEntry("operations.ingredient.status_changed", "operations.ingredient", row.Id)
        {
            Detail = new IngredientStatusDetail(new(active, command.Active)),
        }, cancellationToken).ConfigureAwait(false);
        return await IngredientViews.LoadAsync(session, row.Id, cancellationToken).ConfigureAwait(false);
    }
}
