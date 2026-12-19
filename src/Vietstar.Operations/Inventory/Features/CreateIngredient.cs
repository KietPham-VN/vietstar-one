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

/// <summary>Creates a raw ingredient counted in its base unit (US-POS-011).</summary>
public sealed record CreateIngredient(string Name, BaseUnit BaseUnit, string? IdempotencyKey = null)
    : IAppCommand<IngredientView>, IIdempotentCommand, ICompanyRequest
{
    static string IAppCommand<IngredientView>.Name => "operations.ingredient.create";

    string? IIdempotentCommand.IdempotencyKey => string.IsNullOrEmpty(IdempotencyKey) ? null : IdempotencyKey;

    public byte[] CanonicalRequest() => CanonicalJson.Array().Text(Name).Text(BaseUnit.Code()).EndArray().ToUtf8Bytes();
}

internal sealed class CreateIngredientValidator : AbstractValidator<CreateIngredient>
{
    public CreateIngredientValidator()
    {
        RuleFor(x => x.Name).Must(name => Text.Fits(name, 80));
        RuleFor(x => x.BaseUnit).IsInEnum();
    }
}

internal sealed class CreateIngredientAuthorizer(IAccessControl access) : IRequestAuthorizer<CreateIngredient>
{
    public ValueTask AuthorizeAsync(CreateIngredient request, OperationContext context, CancellationToken cancellationToken) =>
        OperationsAccess.RequireCompanyAsync(access, context, OperationsPermissions.IngredientsManage, GrantLock.Shared, cancellationToken);
}

internal sealed class CreateIngredientHandler(DatabaseSession session, AuditLog audit, IClock clock) : ICommandHandler<CreateIngredient, IngredientView>
{
    public async ValueTask<IngredientView> Handle(CreateIngredient command, CancellationToken cancellationToken)
    {
        var row = new IngredientRow
        {
            Id = UuidV7.New(),
            Name = command.Name.Trim(),
            BaseUnit = command.BaseUnit.Code(),
            Version = 1,
            CreatedAt = clock.UtcNow,
            UpdatedAt = clock.UtcNow,
        };
        var db = session.Db<OperationsDbContext>();
        db.Add(row);
        try
        {
            await db.SaveChangesAsync(cancellationToken).ConfigureAwait(false);
        }
        catch (Exception error) when (DatabaseErrors.IsUniqueViolation(error, IngredientConfiguration.NameKey))
        {
            throw new VietstarException(ErrorCode.Conflict, "an ingredient with this name exists");
        }
        await audit.AppendAsync(new AuditEntry("operations.ingredient.created", "operations.ingredient", row.Id)
        {
            Detail = new IngredientCreatedDetail(new(row.Name), Units.ParseBase(row.BaseUnit)),
        }, cancellationToken).ConfigureAwait(false);
        return IngredientViews.Of(row);
    }
}

/// <summary>Every ingredient, by name.</summary>
public sealed record ListIngredients : IAppQuery<IReadOnlyList<IngredientView>>, IAnyBranchRequest
{
    static string IAppQuery<IReadOnlyList<IngredientView>>.Name => "operations.ingredient.list";
}

internal sealed class ListIngredientsAuthorizer(IAccessControl access, DatabaseSession session) : IRequestAuthorizer<ListIngredients>
{
    // Company master data, the same for every branch: read by its holders at any active branch, managed at Global.
    public ValueTask AuthorizeAsync(ListIngredients request, OperationContext context, CancellationToken cancellationToken) =>
        OperationsAccess.RequireAtActiveBranchAsync(access, session, context, OperationsPermissions.IngredientsRead, cancellationToken);
}

internal sealed class ListIngredientsHandler(DatabaseSession session) : IQueryHandler<ListIngredients, IReadOnlyList<IngredientView>>
{
    public async ValueTask<IReadOnlyList<IngredientView>> Handle(ListIngredients query, CancellationToken cancellationToken)
    {
        var rows = await session.Db<OperationsDbContext>().Set<IngredientRow>().OrderBy(x => x.Name).ToListAsync(cancellationToken).ConfigureAwait(false);
        return [.. rows.Select(IngredientViews.Of)];
    }
}

internal static class IngredientViews
{
    public static IngredientView Of(IngredientRow row) => new(row.Id, row.Name, Units.ParseBase(row.BaseUnit), row.Status == "active", row.Version);
}

/// <summary>Audit detail of a new ingredient (ADR 0015).</summary>
public sealed record IngredientCreatedDetail(AuditText Name, BaseUnit BaseUnit) : IAuditDetail;
