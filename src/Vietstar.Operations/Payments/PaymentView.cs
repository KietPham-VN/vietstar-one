namespace Vietstar.Operations.Payments;

/// <summary>A succeeded payment of a whole order, in whole VND: the amount due, the cash received and the change.</summary>
public sealed record PaymentView(
    Guid Id,
    Guid OrderId,
    Guid BranchId,
    string Method,
    long Amount,
    long Received,
    long Change,
    Guid ShiftId,
    Guid CashierId,
    DateOnly BusinessDate,
    DateTimeOffset SucceededAt);
