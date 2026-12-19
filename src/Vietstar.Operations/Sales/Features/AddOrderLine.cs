using FluentValidation;
using Mediator;
using Vietstar.Application;
using Vietstar.Database;
using Vietstar.Database.Pipeline;
using Vietstar.Operations.Branches;
using Vietstar.Operations.Menu;
using Vietstar.Operations.Persistence;
using Vietstar.Operations.Sales.Persistence;
using Vietstar.SharedKernel;

namespace Vietstar.Operations.Sales.Features;

/// <summary>
/// Adds a line to an unpaid order (US-POS-028): the variant must be sellable at the order's branch, and the price and
/// names are the server's, stored on the line (BR-POS-017, 022). The modifiers must be offered with the item within
/// their groups' limits (US-POS-008); the unit price is the variant's effective price plus theirs. A paid order takes
/// no new line (BR-POS-079).
/// </summary>
public sealed record AddOrderLine(Guid OrderId, Guid VariantId, int Quantity, string? Note, string? IdempotencyKey = null, IReadOnlyList<Guid>? Modifiers = null)
    : IAppCommand<OrderView>, IIdempotentCommand, IBranchResourceRequest
{
    static string IAppCommand<OrderView>.Name => "operations.order.add_line";

    string? IIdempotentCommand.IdempotencyKey => string.IsNullOrEmpty(IdempotencyKey) ? null : IdempotencyKey;

    /// <summary>Every modifier an item can offer: ten groups (SetItemModifierGroups) of at most ten selected each.</summary>
    public const int MaxModifiers = 100;

    /// <summary>
    /// A line without modifiers keeps the canonical form of increment 06.1, so that stored receipts keep their
    /// fingerprints; the modifiers follow only when there are some.
    /// </summary>
    public byte[] CanonicalRequest()
    {
        var json = CanonicalJson.Array().Text(OrderId.ToString("D")).Text(VariantId.ToString("D")).Number(Quantity).Text(Note ?? string.Empty);
        if (Modifiers is { Count: > 0 })
        {
            json.Texts(Modifiers.Select(m => m.ToString("D")));
        }
        return json.EndArray().ToUtf8Bytes();
    }
}

internal sealed class AddOrderLineValidator : AbstractValidator<AddOrderLine>
{
    public AddOrderLineValidator()
    {
        RuleFor(x => x.Quantity).InclusiveBetween(1, 99);
        RuleFor(x => x.Note).Must(note => Text.FitsOptional(note, 140));
        RuleFor(x => x.Modifiers).Must(m => m is null || m.Count <= AddOrderLine.MaxModifiers).WithMessage("at most one hundred modifiers");
    }
}

internal sealed class AddOrderLineAuthorizer(IAccessControl access, DatabaseSession session) : IRequestAuthorizer<AddOrderLine>
{
    public async ValueTask AuthorizeAsync(AddOrderLine request, OperationContext context, CancellationToken cancellationToken)
    {
        var branch = await SalesBook.BranchOfOrderAsync(session, request.OrderId, cancellationToken).ConfigureAwait(false);
        await OperationsAccess.RequireForResourceAsync(access, context, OperationsPermissions.OrdersCreate, branch, GrantLock.Shared, cancellationToken)
            .ConfigureAwait(false);
    }
}

internal sealed class AddOrderLineHandler(DatabaseSession session, AuditLog audit, IRequestContext request, IClock clock)
    : ICommandHandler<AddOrderLine, OrderView>
{
    public async ValueTask<OrderView> Handle(AddOrderLine command, CancellationToken cancellationToken)
    {
        var order = await SalesBook.LockOrderAsync(session, command.OrderId, cancellationToken).ConfigureAwait(false);
        if (order.PaymentStatus != PaymentStatuses.Unpaid)
        {
            throw new VietstarException(ErrorCode.FailedPrecondition, "the order is paid");
        }
        // An order without lines does not keep its branch from being deactivated (BR-POS-009); none is added afterwards.
        await BranchDirectory.RequireActiveAsync(session, order.BranchId, cancellationToken).ConfigureAwait(false);
        var variant = await MenuCatalog.SellableAsync(session, order.BranchId, command.VariantId, cancellationToken).ConfigureAwait(false)
            ?? throw new VietstarException(ErrorCode.FailedPrecondition, "the variant is not sold at this branch");
        var modifiers = await MenuCatalog.ChooseAsync(session, order.BranchId, variant.ItemId, command.Modifiers ?? [], cancellationToken).ConfigureAwait(false);
        var now = clock.UtcNow;
        var unitPrice = checked(variant.Price + modifiers.Sum(m => m.Price));
        var amount = checked(unitPrice * command.Quantity);
        var line = new OrderLineRow
        {
            Id = UuidV7.New(),
            OrderId = order.Id,
            BranchId = order.BranchId,
            LineNo = order.LineCount + 1,
            VariantId = variant.VariantId,
            ItemName = variant.ItemName,
            VariantName = variant.VariantName,
            UnitPrice = unitPrice,
            Quantity = command.Quantity,
            Amount = amount,
            Note = Text.Optional(command.Note),
            CreatedAt = now,
            CreatedBy = OperationsAccess.Staff(request.Current),
            Version = 1,
        };
        var db = session.Db<OperationsDbContext>();
        db.Add(line);
        db.AddRange(modifiers.Select((m, i) => new OrderLineModifierRow { OrderLineId = line.Id, Position = i + 1, ModifierId = m.ModifierId, Name = m.Name, Price = m.Price }));
        await db.SaveChangesAsync(cancellationToken).ConfigureAwait(false);
        await using (var total = session.Sql("UPDATE operations_orders SET total = total + $2, version = version + 1, updated_at = $3 WHERE id = $1")
            .With(order.Id).With(amount).With(now))
        {
            await total.ExecuteNonQueryAsync(cancellationToken).ConfigureAwait(false);
        }
        await audit.AppendAsync(new AuditEntry("operations.order_line.added", "operations.order_line", line.Id)
        {
            BranchId = order.BranchId,
            Detail = new OrderLineAddedDetail(order.Id, line.VariantId, line.Quantity, line.UnitPrice, modifiers.Count),
        }, cancellationToken).ConfigureAwait(false);
        return await SalesBook.ViewAsync(session, order.Id, cancellationToken).ConfigureAwait(false);
    }
}

/// <summary>Audit detail of a new order line, prices in whole VND (ADR 0015).</summary>
public sealed record OrderLineAddedDetail(Guid OrderId, Guid VariantId, int Quantity, long UnitPrice, int Modifiers) : IAuditDetail;
