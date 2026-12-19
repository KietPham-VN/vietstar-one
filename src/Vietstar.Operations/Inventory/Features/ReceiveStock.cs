using FluentValidation;
using Mediator;
using Vietstar.Application;
using Vietstar.Database;
using Vietstar.Database.Pipeline;
using Vietstar.Operations.Branches;
using Vietstar.SharedKernel;

namespace Vietstar.Operations.Inventory.Features;

/// <summary>
/// Posts a stock receipt at a branch (US-POS-018, BR-POS-048): the quantity in thousandths of the entered unit and the
/// acquisition cost per entered unit in millionths of a VND. Both are stored per base unit, exactly or not at all (ADR
/// 0013). Needs no open shift (AC-US-POS-018-08). The cost is stored as entered; no average cost is derived in 06.1.
/// </summary>
public sealed record ReceiveStock(
    Guid BranchId,
    Guid IngredientId,
    long QuantityMilli,
    EnteredUnit Unit,
    long UnitCostMicro,
    DateTimeOffset ReceivedAt,
    string? Reference,
    string? Note,
    string? IdempotencyKey = null) : IAppCommand<StockMovementView>, IIdempotentCommand, IBranchRequest
{
    static string IAppCommand<StockMovementView>.Name => "operations.stock.receive";

    string? IIdempotentCommand.IdempotencyKey => string.IsNullOrEmpty(IdempotencyKey) ? null : IdempotencyKey;

    public byte[] CanonicalRequest() => CanonicalJson.Array()
        .Text(BranchId.ToString("D")).Text(IngredientId.ToString("D")).Number(QuantityMilli).Text(Unit.Code()).Number(UnitCostMicro)
        .Number(ReceivedAt.ToUnixTimeMilliseconds()).Text(Reference ?? string.Empty).Text(Note ?? string.Empty)
        .EndArray().ToUtf8Bytes();
}

internal sealed class ReceiveStockValidator : AbstractValidator<ReceiveStock>
{
    /// <summary>Tolerance for the clock of the device that sent the time received.</summary>
    private static readonly TimeSpan ClockSkew = TimeSpan.FromMinutes(1);

    public ReceiveStockValidator(IClock clock)
    {
        RuleFor(x => x.QuantityMilli).InclusiveBetween(1, Quantity.MaxMilli);
        RuleFor(x => x.Unit).IsInEnum();
        RuleFor(x => x.UnitCostMicro).InclusiveBetween(0, UnitCost.MaxMicro);
        RuleFor(x => x.ReceivedAt).Must(at => at <= clock.UtcNow + ClockSkew).WithMessage("the time received is in the future");
        RuleFor(x => x.Reference).Must(reference => Text.FitsOptional(reference, 60));
        RuleFor(x => x.Note).Must(note => Text.FitsOptional(note, 200));
    }
}

internal sealed class ReceiveStockAuthorizer(IAccessControl access) : IRequestAuthorizer<ReceiveStock>
{
    public ValueTask AuthorizeAsync(ReceiveStock request, OperationContext context, CancellationToken cancellationToken) =>
        OperationsAccess.RequireAtBranchAsync(access, context, OperationsPermissions.StockReceive, request.BranchId, GrantLock.Shared, cancellationToken);
}

internal sealed class ReceiveStockHandler(DatabaseSession session, AuditLog audit, IRequestContext request, IClock clock)
    : ICommandHandler<ReceiveStock, StockMovementView>
{
    public async ValueTask<StockMovementView> Handle(ReceiveStock command, CancellationToken cancellationToken)
    {
        await BranchDirectory.RequireActiveAsync(session, command.BranchId, cancellationToken).ConfigureAwait(false);
        var ingredient = (await IngredientCatalog.FindAsync(session, [command.IngredientId], cancellationToken).ConfigureAwait(false))
            .GetValueOrDefault(command.IngredientId);
        if (ingredient is not { Active: true })
        {
            throw new VietstarException(ErrorCode.InvalidInput, "unknown or inactive ingredient");
        }
        var entered = Quantity.FromMilli(command.QuantityMilli);
        var quantity = Quantity.FromEntered(command.QuantityMilli, command.Unit, ingredient.BaseUnit);
        var unitCost = UnitCost.FromDecimal(UnitCost.FromMicro(command.UnitCostMicro).Value / command.Unit.Factor());
        var draft = new MovementDraft(command.BranchId, command.IngredientId, StockMovementTypes.Receipt, quantity, "stock_receipt", UuidV7.New(),
            command.ReceivedAt, OperationsAccess.Staff(request.Current))
        {
            Entered = entered,
            EnteredUnit = command.Unit,
            UnitCost = unitCost,
            Reference = Text.Optional(command.Reference),
            Note = Text.Optional(command.Note),
        };
        var movement = (await StockLedger.PostAsync(session, [draft], clock.UtcNow, cancellationToken).ConfigureAwait(false))[0];
        await audit.AppendAsync(new AuditEntry("operations.stock.received", "operations.stock_movement", movement.Id)
        {
            BranchId = command.BranchId,
            Detail = new StockReceivedDetail(command.IngredientId, quantity.Value, unitCost.Value),
        }, cancellationToken).ConfigureAwait(false);
        return movement;
    }
}

/// <summary>Audit detail of a receipt: the ingredient, the quantity in its base unit and the cost per base unit (ADR 0015).</summary>
public sealed record StockReceivedDetail(Guid IngredientId, decimal Quantity, decimal UnitCost) : IAuditDetail;
