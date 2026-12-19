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
/// Sets an ingredient's pack units (US-POS-012, BR-POS-025): every existing one is sent with its id, new ones without.
/// A factor is in thousandths of the base unit, above zero; a pack unit is removed by deactivating it. A factor change
/// never alters a receipt already posted, which keeps the factor it was entered with (AC-US-POS-012-04).
/// </summary>
public sealed record SetIngredientPackUnits(Guid IngredientId, IReadOnlyList<PackUnitChange> PackUnits, long ExpectedVersion, string? IdempotencyKey = null)
    : IAppCommand<IngredientView>, IIdempotentCommand, ICompanyRequest
{
    static string IAppCommand<IngredientView>.Name => "operations.ingredient.set_pack_units";

    string? IIdempotentCommand.IdempotencyKey => string.IsNullOrEmpty(IdempotencyKey) ? null : IdempotencyKey;

    public byte[] CanonicalRequest()
    {
        var json = CanonicalJson.Array().Text(IngredientId.ToString("D")).BeginArray();
        foreach (var unit in PackUnits)
        {
            json.BeginArray().Text(unit.Id?.ToString("D") ?? string.Empty).Text(unit.Name).Number(unit.FactorMilli).Number(unit.Active ? 1 : 0).EndArray();
        }
        return json.EndArray().Number(ExpectedVersion).EndArray().ToUtf8Bytes();
    }
}

/// <summary>Audit detail of the pack units set: how many were added and changed, and how many are active after.</summary>
public sealed record PackUnitsSetDetail(int Added, int Changed, Change<int> ActiveUnits) : IAuditDetail;

internal sealed class SetIngredientPackUnitsValidator : AbstractValidator<SetIngredientPackUnits>
{
    /// <summary>10^6 base units, in thousandths.</summary>
    private const long MaxFactorMilli = 1_000_000_000;

    public SetIngredientPackUnitsValidator()
    {
        RuleFor(x => x.PackUnits).NotNull().Must(units => units.Count <= 10).WithMessage("at most ten pack units");
        RuleForEach(x => x.PackUnits).Must(unit => unit is not null && Text.Fits(unit.Name, 40) && unit.FactorMilli is > 0 and <= MaxFactorMilli);
        RuleFor(x => x.PackUnits)
            .Must(units => units.Select(u => u?.Name.Trim()).Distinct(StringComparer.Ordinal).Count() == units.Count)
            .When(x => x.PackUnits is not null).WithMessage("pack unit names are distinct");
        RuleFor(x => x.PackUnits)
            .Must(units => units.Select(u => u?.Id).OfType<Guid>().Distinct().Count() == units.Select(u => u?.Id).OfType<Guid>().Count())
            .When(x => x.PackUnits is not null).WithMessage("each pack unit is sent once");
        RuleFor(x => x.ExpectedVersion).GreaterThan(0);
    }
}

internal sealed class SetIngredientPackUnitsAuthorizer(IAccessControl access) : IRequestAuthorizer<SetIngredientPackUnits>
{
    public ValueTask AuthorizeAsync(SetIngredientPackUnits request, OperationContext context, CancellationToken cancellationToken) =>
        OperationsAccess.RequireCompanyAsync(access, context, OperationsPermissions.IngredientsManage, GrantLock.Shared, cancellationToken);
}

internal sealed class SetIngredientPackUnitsHandler(DatabaseSession session, AuditLog audit, IClock clock)
    : ICommandHandler<SetIngredientPackUnits, IngredientView>
{
    public async ValueTask<IngredientView> Handle(SetIngredientPackUnits command, CancellationToken cancellationToken)
    {
        await RowLocks.IngredientAsync(session, command.IngredientId, command.ExpectedVersion, cancellationToken).ConfigureAwait(false);
        var db = session.Db<OperationsDbContext>();
        var ingredient = await db.Set<IngredientRow>().SingleAsync(x => x.Id == command.IngredientId, cancellationToken).ConfigureAwait(false);
        var existing = await db.Set<PackUnitRow>().Where(x => x.IngredientId == command.IngredientId).ToListAsync(cancellationToken).ConfigureAwait(false);
        var sent = command.PackUnits.Where(u => u.Id is not null).Select(u => u.Id!.Value).ToHashSet();
        if (!sent.SetEquals(existing.Select(x => x.Id)))
        {
            throw new VietstarException(ErrorCode.InvalidInput, "every existing pack unit is sent, and only those");
        }
        var now = clock.UtcNow;
        var activeBefore = existing.Count(x => x.Status == IngredientViews.Active);
        var (added, changed) = (0, 0);
        foreach (var unit in command.PackUnits)
        {
            var (name, factor, status) = (unit.Name.Trim(), Quantity.FromMilli(unit.FactorMilli).Value, unit.Active ? IngredientViews.Active : IngredientViews.Inactive);
            if (unit.Id is not { } id)
            {
                db.Add(new PackUnitRow { Id = UuidV7.New(), IngredientId = ingredient.Id, Name = name, Factor = factor, Status = status, CreatedAt = now, UpdatedAt = now });
                added++;
                continue;
            }
            var row = existing.Single(x => x.Id == id);
            if (row.Name != name || row.Factor != factor || row.Status != status)
            {
                (row.Name, row.Factor, row.Status, row.UpdatedAt) = (name, factor, status, now);
                changed++;
            }
        }
        (ingredient.Version, ingredient.UpdatedAt) = (ingredient.Version + 1, now);
        // Two units may swap names in one save: the names are staged (Renames), a duplicate final name is still refused.
        await Renames.SaveRenamedAsync(db, existing, SaveAsync, cancellationToken).ConfigureAwait(false);
        await audit.AppendAsync(new AuditEntry("operations.ingredient.pack_units_set", "operations.ingredient", ingredient.Id)
        {
            Detail = new PackUnitsSetDetail(added, changed, new(activeBefore, command.PackUnits.Count(u => u.Active))),
        }, cancellationToken).ConfigureAwait(false);
        return await IngredientViews.LoadAsync(session, ingredient.Id, cancellationToken).ConfigureAwait(false);
    }

    private static async Task SaveAsync(OperationsDbContext db, CancellationToken cancellationToken)
    {
        try
        {
            await db.SaveChangesAsync(cancellationToken).ConfigureAwait(false);
        }
        catch (Exception error) when (DatabaseErrors.IsUniqueViolation(error, PackUnitConfiguration.NameKey))
        {
            throw new VietstarException(ErrorCode.InvalidInput, "pack unit names are distinct");
        }
    }
}
