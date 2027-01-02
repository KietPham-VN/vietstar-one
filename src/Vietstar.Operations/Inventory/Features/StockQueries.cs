using FluentValidation;
using Mediator;
using Microsoft.EntityFrameworkCore;
using Vietstar.Application;
using Vietstar.Database;
using Vietstar.Operations.Branches;
using Vietstar.Operations.Inventory.Persistence;
using Vietstar.Operations.Persistence;
using Vietstar.SharedKernel;

namespace Vietstar.Operations.Inventory.Features;

/// <summary>A branch's stock balances, by ingredient name; negative balances stay negative (AC-US-POS-022-03).</summary>
public sealed record ListStockBalances(Guid BranchId) : IAppQuery<IReadOnlyList<StockBalanceView>>, IBranchRequest
{
    static string IAppQuery<IReadOnlyList<StockBalanceView>>.Name => "operations.stock.balances";
}

internal sealed class ListStockBalancesAuthorizer(IAccessControl access) : IRequestAuthorizer<ListStockBalances>
{
    public ValueTask AuthorizeAsync(ListStockBalances request, OperationContext context, CancellationToken cancellationToken) =>
        OperationsAccess.RequireAtBranchAsync(access, context, OperationsPermissions.StockRead, request.BranchId, GrantLock.None, cancellationToken);
}

internal sealed class ListStockBalancesHandler(DatabaseSession session) : IQueryHandler<ListStockBalances, IReadOnlyList<StockBalanceView>>
{
    public async ValueTask<IReadOnlyList<StockBalanceView>> Handle(ListStockBalances query, CancellationToken cancellationToken)
    {
        await BranchDirectory.RequireExistingAsync(session, query.BranchId, cancellationToken).ConfigureAwait(false);
        return await StockViews.BalancesAsync(session, query.BranchId, cancellationToken).ConfigureAwait(false);
    }
}

/// <summary>
/// An ingredient's movements at a branch, newest first (or oldest first when asked), by type and period, one page at a
/// time (AC-US-POS-022-02). The order is the time the movement happened, which a receipt may set in the past, then the
/// identifier. <paramref name="After"/> is the last movement of the previous page.
/// </summary>
public sealed record ListStockMovements(
    Guid BranchId,
    Guid IngredientId,
    string? Type = null,
    DateTimeOffset? From = null,
    DateTimeOffset? To = null,
    int PageSize = 50,
    Guid? After = null,
    bool OldestFirst = false) : IAppQuery<StockMovementPage>, IBranchRequest
{
    static string IAppQuery<StockMovementPage>.Name => "operations.stock.movements";
}

internal sealed class ListStockMovementsValidator : AbstractValidator<ListStockMovements>
{
    public ListStockMovementsValidator()
    {
        RuleFor(x => x.PageSize).InclusiveBetween(1, 200);
        RuleFor(x => x.Type).Must(t => t is null or StockMovementTypes.Receipt or StockMovementTypes.SaleConsumption
            or StockMovementTypes.BatchConsumption or StockMovementTypes.BatchProduction);
    }
}

internal sealed class ListStockMovementsAuthorizer(IAccessControl access) : IRequestAuthorizer<ListStockMovements>
{
    public ValueTask AuthorizeAsync(ListStockMovements request, OperationContext context, CancellationToken cancellationToken) =>
        OperationsAccess.RequireAtBranchAsync(access, context, OperationsPermissions.StockRead, request.BranchId, GrantLock.None, cancellationToken);
}

internal sealed class ListStockMovementsHandler(DatabaseSession session) : IQueryHandler<ListStockMovements, StockMovementPage>
{
    public async ValueTask<StockMovementPage> Handle(ListStockMovements query, CancellationToken cancellationToken)
    {
        // The branch filter comes from the authorized request; the cursor can only narrow it (BR-POS-004).
        var movements = session.Db<OperationsDbContext>().Set<StockMovementRow>()
            .Where(x => x.BranchId == query.BranchId && x.IngredientId == query.IngredientId);
        if (query.Type is { } type)
        {
            movements = movements.Where(x => x.MovementType == type);
        }
        if (query.From is { } from)
        {
            movements = movements.Where(x => x.OccurredAt >= from);
        }
        if (query.To is { } to)
        {
            movements = movements.Where(x => x.OccurredAt < to);
        }
        if (query.After is { } after)
        {
            // Movements never change, so the token stays the identifier and its time is read here, within this list only.
            var at = await session.Db<OperationsDbContext>().Set<StockMovementRow>()
                .Where(x => x.Id == after && x.BranchId == query.BranchId && x.IngredientId == query.IngredientId)
                .Select(x => (DateTimeOffset?)x.OccurredAt).SingleOrDefaultAsync(cancellationToken).ConfigureAwait(false)
                ?? throw new VietstarException(ErrorCode.InvalidInput);
            movements = query.OldestFirst
                ? movements.Where(x => EF.Functions.GreaterThan(ValueTuple.Create(x.OccurredAt, x.Id), ValueTuple.Create(at, after)))
                : movements.Where(x => EF.Functions.LessThan(ValueTuple.Create(x.OccurredAt, x.Id), ValueTuple.Create(at, after)));
        }
        var ordered = query.OldestFirst
            ? movements.OrderBy(x => x.OccurredAt).ThenBy(x => x.Id)
            : movements.OrderByDescending(x => x.OccurredAt).ThenByDescending(x => x.Id);
        var page = await ordered.Take(query.PageSize + 1).ToListAsync(cancellationToken).ConfigureAwait(false);
        var more = page.Count > query.PageSize;
        var items = page.Take(query.PageSize).Select(StockViews.Of).ToList();
        return new StockMovementPage(items, more ? items[^1].Id : null);
    }
}
