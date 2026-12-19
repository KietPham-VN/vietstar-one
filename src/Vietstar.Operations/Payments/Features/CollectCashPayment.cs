using FluentValidation;
using Mediator;
using Vietstar.Application;
using Vietstar.Database;
using Vietstar.Database.Pipeline;
using Vietstar.Operations.Payments.Persistence;
using Vietstar.Operations.Persistence;
using Vietstar.Operations.Sales;
using Vietstar.Operations.Shifts;
using Vietstar.SharedKernel;

namespace Vietstar.Operations.Payments.Features;

/// <summary>
/// Takes cash for a whole unpaid order (US-POS-041) into the open shift the cashier takes part in: the order is
/// locked, paid once (BR-POS-097, also a partial unique index), and the sale is written to the drawer's cash ledger in
/// the same transaction. <paramref name="Received"/> null means the exact amount; less than the total is refused.
/// </summary>
public sealed record CollectCashPayment(Guid OrderId, long? Received, string? IdempotencyKey = null)
    : IAppCommand<PaymentView>, IIdempotentCommand, IBranchResourceRequest
{
    static string IAppCommand<PaymentView>.Name => "operations.payment.collect_cash";

    string? IIdempotentCommand.IdempotencyKey => string.IsNullOrEmpty(IdempotencyKey) ? null : IdempotencyKey;

    public byte[] CanonicalRequest() => CanonicalJson.Array().Text(OrderId.ToString("D")).NumberOrNull(Received).EndArray().ToUtf8Bytes();
}

internal sealed class CollectCashPaymentValidator : AbstractValidator<CollectCashPayment>
{
    public CollectCashPaymentValidator() =>
        RuleFor(x => x.Received).InclusiveBetween(0, 10_000_000_000).When(x => x.Received is not null);
}

internal sealed class CollectCashPaymentAuthorizer(IAccessControl access, DatabaseSession session) : IRequestAuthorizer<CollectCashPayment>
{
    public async ValueTask AuthorizeAsync(CollectCashPayment request, OperationContext context, CancellationToken cancellationToken)
    {
        var branch = await SalesBook.BranchOfOrderAsync(session, request.OrderId, cancellationToken).ConfigureAwait(false);
        await OperationsAccess.RequireForResourceAsync(access, context, OperationsPermissions.PaymentsCollect, branch, GrantLock.Shared, cancellationToken)
            .ConfigureAwait(false);
    }
}

internal sealed class CollectCashPaymentHandler(DatabaseSession session, AuditLog audit, IRequestContext request, IClock clock)
    : ICommandHandler<CollectCashPayment, PaymentView>
{
    public async ValueTask<PaymentView> Handle(CollectCashPayment command, CancellationToken cancellationToken)
    {
        var order = await SalesBook.LockOrderAsync(session, command.OrderId, cancellationToken).ConfigureAwait(false);
        if (order.PaymentStatus != SalesBook.Unpaid)
        {
            throw new VietstarException(ErrorCode.FailedPrecondition, "the order is already paid");
        }
        if (order.LineCount == 0)
        {
            throw new VietstarException(ErrorCode.FailedPrecondition, "the order has no line");
        }
        var received = command.Received ?? order.Total;
        if (received < order.Total)
        {
            throw new VietstarException(ErrorCode.InvalidInput, "the cash received is less than the total");
        }
        var cashier = OperationsAccess.Staff(request.Current);
        var shift = await ShiftGate.RequireParticipantAsync(session, order.BranchId, cashier, cancellationToken).ConfigureAwait(false);
        var now = clock.UtcNow;
        var payment = new PaymentRow
        {
            Id = UuidV7.New(),
            BranchId = order.BranchId,
            OrderId = order.Id,
            Amount = order.Total,
            Received = received,
            Change = received - order.Total,
            ShiftId = shift,
            CashierId = cashier,
            BusinessDate = BusinessDate.Of(now),
            SucceededAt = now,
        };
        var db = session.Db<OperationsDbContext>();
        db.Add(payment);
        try
        {
            await db.SaveChangesAsync(cancellationToken).ConfigureAwait(false);
        }
        catch (Exception error) when (DatabaseErrors.IsUniqueViolation(error, PaymentConfiguration.OneActiveKey))
        {
            throw new VietstarException(ErrorCode.FailedPrecondition, "the order is already paid");
        }
        await CashLedger.RecordSaleAsync(session, order.BranchId, shift, payment.Id, order.Total, cashier, now, cancellationToken).ConfigureAwait(false);
        await SalesBook.MarkPaidAsync(session, order.Id, now, cancellationToken).ConfigureAwait(false);
        await audit.AppendAsync(new AuditEntry("operations.payment.cash_collected", "operations.payment", payment.Id)
        {
            BranchId = order.BranchId,
            Detail = new CashPaymentDetail(order.Id, payment.Amount, payment.Received, payment.Change),
        }, cancellationToken).ConfigureAwait(false);
        return new PaymentView(payment.Id, payment.OrderId, payment.BranchId, payment.Method, payment.Amount, payment.Received, payment.Change,
            payment.ShiftId, payment.CashierId, payment.BusinessDate, payment.SucceededAt);
    }
}

/// <summary>Audit detail of a cash payment in whole VND (ADR 0015).</summary>
public sealed record CashPaymentDetail(Guid OrderId, long Amount, long Received, long Change) : IAuditDetail;
