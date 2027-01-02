using Mediator;
using Vietstar.Application;
using Vietstar.Database;
using Vietstar.Database.Pipeline;
using Vietstar.SharedKernel;

namespace Vietstar.Operations.Sales.Features;

/// <summary>
/// Starts preparing a line (US-POS-030): the line moves from created to preparing by a conditional update, so of two
/// baristas only one succeeds. The recipes that apply at the branch now, the variant's and each modifier's (PBD-01,
/// BR-POS-033), are deducted once, line quantity times each recipe line that applies to the order's service mode
/// (PBD-10, BR-POS-035, 036), in the same transaction (BR-POS-039, 040); each movement names its recipe version.
/// Payment is not required; stock may go negative (BR-POS-045).
/// </summary>
public sealed record StartLinePreparation(Guid LineId, string? IdempotencyKey = null)
    : IAppCommand<OrderView>, IIdempotentCommand, IBranchResourceRequest
{
    static string IAppCommand<OrderView>.Name => "operations.order_line.start_preparation";

    string? IIdempotentCommand.IdempotencyKey => string.IsNullOrEmpty(IdempotencyKey) ? null : IdempotencyKey;

    public byte[] CanonicalRequest() => CanonicalJson.Array().Text(LineId.ToString("D")).EndArray().ToUtf8Bytes();
}

internal sealed class StartLinePreparationAuthorizer(IAccessControl access, DatabaseSession session) : IRequestAuthorizer<StartLinePreparation>
{
    public async ValueTask AuthorizeAsync(StartLinePreparation request, OperationContext context, CancellationToken cancellationToken)
    {
        var branch = await SalesBook.BranchOfLineAsync(session, request.LineId, cancellationToken).ConfigureAwait(false);
        await OperationsAccess.RequireForResourceAsync(access, context, OperationsPermissions.OrdersPrepare, branch, GrantLock.Shared, cancellationToken)
            .ConfigureAwait(false);
    }
}

internal sealed class StartLinePreparationHandler(DatabaseSession session, AuditLog audit, IRequestContext request, IClock clock)
    : ICommandHandler<StartLinePreparation, OrderView>
{
    public async ValueTask<OrderView> Handle(StartLinePreparation command, CancellationToken cancellationToken)
    {
        var now = clock.UtcNow;
        var barista = OperationsAccess.Staff(request.Current);
        var started = await LineTransitions.MoveAsync(session, command.LineId, "preparing", "created",
            "preparation_started_at = $3, preparation_started_by = $4", now, barista, cancellationToken).ConfigureAwait(false);
        var movements = await PreparationStock.ConsumeAsync(session, command.LineId, started, now, barista, cancellationToken).ConfigureAwait(false);
        await audit.AppendAsync(new AuditEntry("operations.order_line.preparation_started", "operations.order_line", command.LineId)
        {
            BranchId = started.BranchId,
            Detail = new LineMovedDetail(started.OrderId, movements),
        }, cancellationToken).ConfigureAwait(false);
        return await SalesBook.ViewAsync(session, started.OrderId, cancellationToken).ConfigureAwait(false);
    }
}
