using Mediator;
using Microsoft.EntityFrameworkCore;
using Vietstar.Application;
using Vietstar.Database;
using Vietstar.Operations.Branches;
using Vietstar.Operations.Persistence;
using Vietstar.Operations.Sales.Persistence;
using Vietstar.SharedKernel;

namespace Vietstar.Operations.Sales.Features;

/// <summary>One order with its lines, read at the order's own branch.</summary>
public sealed record GetOrder(Guid OrderId) : IAppQuery<OrderView>, IBranchResourceRequest
{
    static string IAppQuery<OrderView>.Name => "operations.order.get";
}

internal sealed class GetOrderAuthorizer(IAccessControl access, DatabaseSession session) : IRequestAuthorizer<GetOrder>
{
    public async ValueTask AuthorizeAsync(GetOrder request, OperationContext context, CancellationToken cancellationToken)
    {
        var branch = await SalesBook.BranchOfOrderAsync(session, request.OrderId, cancellationToken).ConfigureAwait(false);
        await OperationsAccess.RequireForResourceAsync(access, context, OperationsPermissions.OrdersRead, branch, GrantLock.None, cancellationToken)
            .ConfigureAwait(false);
    }
}

internal sealed class GetOrderHandler(DatabaseSession session) : IQueryHandler<GetOrder, OrderView>
{
    public async ValueTask<OrderView> Handle(GetOrder query, CancellationToken cancellationToken) =>
        await SalesBook.ViewAsync(session, query.OrderId, cancellationToken).ConfigureAwait(false);
}

/// <summary>The branch's orders still unpaid or with a line not yet served, oldest first (the POS order board).</summary>
public sealed record ListActiveOrders(Guid BranchId) : IAppQuery<IReadOnlyList<OrderView>>, IBranchRequest
{
    static string IAppQuery<IReadOnlyList<OrderView>>.Name => "operations.order.list_active";
}

internal sealed class ListActiveOrdersAuthorizer(IAccessControl access) : IRequestAuthorizer<ListActiveOrders>
{
    public ValueTask AuthorizeAsync(ListActiveOrders request, OperationContext context, CancellationToken cancellationToken) =>
        OperationsAccess.RequireAtBranchAsync(access, context, OperationsPermissions.OrdersRead, request.BranchId, GrantLock.None, cancellationToken);
}

internal sealed class ListActiveOrdersHandler(DatabaseSession session) : IQueryHandler<ListActiveOrders, IReadOnlyList<OrderView>>
{
    /// <summary>The board shows at most this many orders; older active orders stay reachable through their number.</summary>
    private const int Limit = 200;

    public async ValueTask<IReadOnlyList<OrderView>> Handle(ListActiveOrders query, CancellationToken cancellationToken)
    {
        await BranchDirectory.RequireExistingAsync(session, query.BranchId, cancellationToken).ConfigureAwait(false);
        var db = session.Db<OperationsDbContext>();
        var lines = db.Set<OrderLineRow>();
        var orders = await db.Set<OrderRow>().AsNoTracking()
            .Where(o => o.BranchId == query.BranchId
                && (o.PaymentStatus == PaymentStatuses.Unpaid || lines.Any(l => l.OrderId == o.Id && l.Status != LineStatuses.Served)))
            .OrderBy(o => o.Number).Take(Limit)
            .ToListAsync(cancellationToken).ConfigureAwait(false);
        var ids = orders.Select(o => o.Id).ToList();
        var all = await lines.AsNoTracking().Where(l => ids.Contains(l.OrderId)).OrderBy(l => l.LineNo)
            .ToListAsync(cancellationToken).ConfigureAwait(false);
        var modifiers = await SalesBook.ModifiersAsync(session, all, cancellationToken).ConfigureAwait(false);
        var byOrder = all.ToLookup(l => l.OrderId);
        return [.. orders.Select(o => SalesBook.Of(o, [.. byOrder[o.Id]], modifiers))];
    }
}
