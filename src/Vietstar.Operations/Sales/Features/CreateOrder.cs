using FluentValidation;
using Mediator;
using Vietstar.Application;
using Vietstar.Database;
using Vietstar.Database.Pipeline;
using Vietstar.Operations.Branches;
using Vietstar.Operations.Persistence;
using Vietstar.Operations.Sales.Persistence;
using Vietstar.Operations.Shifts;
using Vietstar.SharedKernel;

namespace Vietstar.Operations.Sales.Features;

/// <summary>
/// Creates a takeaway order in the open shift the cashier takes part in (US-POS-027, BR-POS-069): a branch-unique
/// number and a ticket that restarts on each business date (BR-POS-073), with an optional label for the counter.
/// </summary>
public sealed record CreateOrder(Guid BranchId, string? Label, string? IdempotencyKey = null)
    : IAppCommand<OrderView>, IIdempotentCommand, IBranchRequest
{
    static string IAppCommand<OrderView>.Name => "operations.order.create";

    string? IIdempotentCommand.IdempotencyKey => string.IsNullOrEmpty(IdempotencyKey) ? null : IdempotencyKey;

    public byte[] CanonicalRequest() => CanonicalJson.Array().Text(BranchId.ToString("D")).Text(Label ?? string.Empty).EndArray().ToUtf8Bytes();
}

internal sealed class CreateOrderValidator : AbstractValidator<CreateOrder>
{
    public CreateOrderValidator()
    {
        RuleFor(x => x.BranchId).NotEmpty();
        RuleFor(x => x.Label).Must(label => Text.FitsOptional(label, 40));
    }
}

internal sealed class CreateOrderAuthorizer(IAccessControl access) : IRequestAuthorizer<CreateOrder>
{
    public ValueTask AuthorizeAsync(CreateOrder request, OperationContext context, CancellationToken cancellationToken) =>
        OperationsAccess.RequireAtBranchAsync(access, context, OperationsPermissions.OrdersCreate, request.BranchId, GrantLock.Shared, cancellationToken);
}

internal sealed class CreateOrderHandler(DatabaseSession session, AuditLog audit, IRequestContext request, IClock clock)
    : ICommandHandler<CreateOrder, OrderView>
{
    public async ValueTask<OrderView> Handle(CreateOrder command, CancellationToken cancellationToken)
    {
        await BranchDirectory.RequireExistingAsync(session, command.BranchId, cancellationToken).ConfigureAwait(false);
        var cashier = OperationsAccess.Staff(request.Current);
        var shift = await ShiftGate.RequireParticipantAsync(session, command.BranchId, cashier, cancellationToken).ConfigureAwait(false);
        var now = clock.UtcNow;
        var date = BusinessDate.Of(now);
        var number = await BranchDirectory.NextOrderNumberAsync(session, command.BranchId, cancellationToken).ConfigureAwait(false);
        int ticket;
        await using (var counter = session.Sql(
            """
            INSERT INTO operations_order_counters (branch_id, business_date, last_ticket) VALUES ($1, $2, 1)
            ON CONFLICT (branch_id, business_date) DO UPDATE SET last_ticket = operations_order_counters.last_ticket + 1
            RETURNING last_ticket
            """).With(command.BranchId).With(date))
        {
            ticket = (int)(await counter.ExecuteScalarAsync(cancellationToken).ConfigureAwait(false))!;
        }
        var order = new OrderRow
        {
            Id = UuidV7.New(),
            BranchId = command.BranchId,
            Number = number,
            BusinessDate = date,
            Ticket = ticket,
            Label = Text.Optional(command.Label),
            ShiftId = shift,
            CreatedBy = cashier,
            CreatedAt = now,
            UpdatedAt = now,
            Version = 1,
        };
        var db = session.Db<OperationsDbContext>();
        db.Add(order);
        await db.SaveChangesAsync(cancellationToken).ConfigureAwait(false);
        await audit.AppendAsync(new AuditEntry("operations.order.created", "operations.order", order.Id)
        {
            BranchId = order.BranchId,
            Detail = new OrderCreatedDetail(order.Number),
        }, cancellationToken).ConfigureAwait(false);
        return SalesBook.Of(order, [], Array.Empty<OrderLineModifierRow>().ToLookup(m => m.OrderLineId));
    }
}

/// <summary>Audit detail of a new order: its branch-unique number (ADR 0015).</summary>
public sealed record OrderCreatedDetail(long Number) : IAuditDetail;
