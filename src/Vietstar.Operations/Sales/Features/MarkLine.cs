using Mediator;
using Vietstar.Application;
using Vietstar.Database;
using Vietstar.Database.Pipeline;
using Vietstar.SharedKernel;

namespace Vietstar.Operations.Sales.Features;

/// <summary>Completes a waiting or preparing line. A waiting line consumes its recipe in the same transaction.</summary>
public sealed record MarkLinePrepared(Guid LineId, string? IdempotencyKey = null)
    : IAppCommand<OrderView>, IIdempotentCommand, IBranchResourceRequest
{
    static string IAppCommand<OrderView>.Name => "operations.order_line.mark_prepared";

    string? IIdempotentCommand.IdempotencyKey => string.IsNullOrEmpty(IdempotencyKey) ? null : IdempotencyKey;

    public byte[] CanonicalRequest() => CanonicalJson.Array().Text(LineId.ToString("D")).EndArray().ToUtf8Bytes();
}

internal sealed class MarkLinePreparedAuthorizer(IAccessControl access, DatabaseSession session) : IRequestAuthorizer<MarkLinePrepared>
{
    public async ValueTask AuthorizeAsync(MarkLinePrepared request, OperationContext context, CancellationToken cancellationToken)
    {
        var branch = await SalesBook.BranchOfLineAsync(session, request.LineId, cancellationToken).ConfigureAwait(false);
        await OperationsAccess.RequireForResourceAsync(access, context, OperationsPermissions.OrdersPrepare, branch, GrantLock.Shared, cancellationToken)
            .ConfigureAwait(false);
    }
}

internal sealed class MarkLinePreparedHandler(DatabaseSession session, AuditLog audit, IRequestContext request, IClock clock)
    : ICommandHandler<MarkLinePrepared, OrderView>
{
    public async ValueTask<OrderView> Handle(MarkLinePrepared command, CancellationToken cancellationToken)
    {
        var now = clock.UtcNow;
        var barista = OperationsAccess.Staff(request.Current);
        var moved = await LineTransitions.MoveAsync(session, command.LineId, "prepared", "created", "prepared_at = $3, prepared_by = $4",
            now, barista, cancellationToken, alternativeFrom: "preparing").ConfigureAwait(false);
        // Starting preparation stamps the recipe and posts stock in the same transaction.
        var movements = moved.HasRecipe ? 0
            : await PreparationStock.ConsumeAsync(session, command.LineId, moved, now, barista, cancellationToken).ConfigureAwait(false);
        await audit.AppendAsync(new AuditEntry("operations.order_line.prepared", "operations.order_line", command.LineId)
        {
            BranchId = moved.BranchId,
            Detail = new LineMovedDetail(moved.OrderId, movements),
        }, cancellationToken).ConfigureAwait(false);
        return await SalesBook.ViewAsync(session, moved.OrderId, cancellationToken).ConfigureAwait(false);
    }
}

/// <summary>
/// Marks a prepared line served (AC-US-POS-031-03): from now it is a sale, dated by the business date it was served
/// (spec section 9.1, basis 2). A served line cannot be served again.
/// </summary>
public sealed record MarkLineServed(Guid LineId, string? IdempotencyKey = null)
    : IAppCommand<OrderView>, IIdempotentCommand, IBranchResourceRequest
{
    static string IAppCommand<OrderView>.Name => "operations.order_line.mark_served";

    string? IIdempotentCommand.IdempotencyKey => string.IsNullOrEmpty(IdempotencyKey) ? null : IdempotencyKey;

    public byte[] CanonicalRequest() => CanonicalJson.Array().Text(LineId.ToString("D")).EndArray().ToUtf8Bytes();
}

internal sealed class MarkLineServedAuthorizer(IAccessControl access, DatabaseSession session) : IRequestAuthorizer<MarkLineServed>
{
    public async ValueTask AuthorizeAsync(MarkLineServed request, OperationContext context, CancellationToken cancellationToken)
    {
        var branch = await SalesBook.BranchOfLineAsync(session, request.LineId, cancellationToken).ConfigureAwait(false);
        await OperationsAccess.RequireForResourceAsync(access, context, OperationsPermissions.OrdersPrepare, branch, GrantLock.Shared, cancellationToken)
            .ConfigureAwait(false);
    }
}

internal sealed class MarkLineServedHandler(DatabaseSession session, AuditLog audit, IRequestContext request, IClock clock)
    : ICommandHandler<MarkLineServed, OrderView>
{
    public async ValueTask<OrderView> Handle(MarkLineServed command, CancellationToken cancellationToken)
    {
        var now = clock.UtcNow;
        var moved = await LineTransitions.MoveAsync(session, command.LineId, "served", "prepared",
            "served_at = $3, served_by = $4, served_business_date = $5", now, OperationsAccess.Staff(request.Current), cancellationToken,
            BusinessDate.Of(now)).ConfigureAwait(false);
        await audit.AppendAsync(new AuditEntry("operations.order_line.served", "operations.order_line", command.LineId)
        {
            BranchId = moved.BranchId,
            Detail = new LineMovedDetail(moved.OrderId, 0),
        }, cancellationToken).ConfigureAwait(false);
        return await SalesBook.ViewAsync(session, moved.OrderId, cancellationToken).ConfigureAwait(false);
    }
}
