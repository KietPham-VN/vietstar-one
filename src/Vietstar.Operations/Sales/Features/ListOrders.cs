using System.Globalization;
using FluentValidation;
using Mediator;
using Microsoft.EntityFrameworkCore;
using Vietstar.Application;
using Vietstar.Database;
using Vietstar.Operations.Branches;
using Vietstar.Operations.Persistence;
using Vietstar.Operations.Sales.Persistence;
using Vietstar.SharedKernel;

namespace Vietstar.Operations.Sales.Features;

/// <summary>
/// The branch's order history: every order, paid and served ones included, newest first (by its number at the branch),
/// a page at a time (keyset). Optionally the orders of one business date, or those with one payment status.
/// </summary>
public sealed record ListOrders(Guid BranchId, DateOnly? BusinessDate = null, string? PaymentStatus = null, int PageSize = 0, string PageToken = "")
    : IAppQuery<Page<OrderView>>, IBranchRequest
{
    static string IAppQuery<Page<OrderView>>.Name => "operations.order.list";

    /// <summary>The list and filters a page token is bound to.</summary>
    internal string Scope =>
        $"orders-v1:{BranchId:D}:{BusinessDate?.ToString("O", CultureInfo.InvariantCulture)}:{PaymentStatus}";

    /// <summary>The number of the last order of the previous page, or null for the first page.</summary>
    internal long? After => string.IsNullOrEmpty(PageToken) ? null : KeysetCursor.Decode<long, Guid>(PageToken, Scope).SortKey;
}

internal sealed class ListOrdersValidator : AbstractValidator<ListOrders>
{
    public ListOrdersValidator()
    {
        RuleFor(x => x.PaymentStatus).Must(status => status is null or PaymentStatuses.Unpaid or PaymentStatuses.Paid)
            .WithMessage("unpaid, paid or no payment status");
        RuleFor(x => x).Must(Paged).WithMessage("a page size of 1 to 200 and a token of this list");
    }

    private static bool Paged(ListOrders query)
    {
        try
        {
            _ = NamePages.Size(query.PageSize);
            _ = query.After;
            return true;
        }
        catch (VietstarException error) when (error.Code == ErrorCode.InvalidInput)
        {
            return false;
        }
    }
}

internal sealed class ListOrdersAuthorizer(IAccessControl access) : IRequestAuthorizer<ListOrders>
{
    public ValueTask AuthorizeAsync(ListOrders request, OperationContext context, CancellationToken cancellationToken) =>
        OperationsAccess.RequireAtBranchAsync(access, context, OperationsPermissions.OrdersRead, request.BranchId, GrantLock.None, cancellationToken);
}

internal sealed class ListOrdersHandler(DatabaseSession session) : IQueryHandler<ListOrders, Page<OrderView>>
{
    public async ValueTask<Page<OrderView>> Handle(ListOrders query, CancellationToken cancellationToken)
    {
        await BranchDirectory.RequireExistingAsync(session, query.BranchId, cancellationToken).ConfigureAwait(false);
        var size = NamePages.Size(query.PageSize);
        var db = session.Db<OperationsDbContext>();
        var orders = db.Set<OrderRow>().AsNoTracking().Where(o => o.BranchId == query.BranchId);
        if (query.BusinessDate is { } date)
        {
            orders = orders.Where(o => o.BusinessDate == date);
        }
        if (query.PaymentStatus is { } status)
        {
            orders = orders.Where(o => o.PaymentStatus == status);
        }
        if (query.After is { } after)
        {
            // The number is unique at the branch, so it alone is the position.
            orders = orders.Where(o => o.Number < after);
        }
        var rows = await orders.OrderByDescending(o => o.Number).Take(size.FetchLimit).ToListAsync(cancellationToken).ConfigureAwait(false);
        string? next = null;
        if (rows.Count > size.Value)
        {
            rows.RemoveAt(rows.Count - 1);
            next = KeysetCursor.Encode(new KeysetCursor<long, Guid>(rows[^1].Number, rows[^1].Id), query.Scope);
        }
        var ids = rows.Select(o => o.Id).ToList();
        var lines = await db.Set<OrderLineRow>().AsNoTracking().Where(l => ids.Contains(l.OrderId)).OrderBy(l => l.LineNo)
            .ToListAsync(cancellationToken).ConfigureAwait(false);
        var modifiers = await SalesBook.ModifiersAsync(session, lines, cancellationToken).ConfigureAwait(false);
        var byOrder = lines.ToLookup(l => l.OrderId);
        return new Page<OrderView>([.. rows.Select(o => SalesBook.Of(o, [.. byOrder[o.Id]], modifiers))], next);
    }
}
