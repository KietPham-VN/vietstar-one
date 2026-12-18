using Vietstar.Operations.Inventory;

namespace Vietstar.Operations.Reporting;

/// <summary>
/// The figures of one branch and business date (roadmap section 9.1, step 10), in whole VND, each with the
/// transactions it sums (AC-US-POS-066-01). Bookings, sales and collections are dated by their own events (spec
/// section 9.1); unpaid served sales, prepayments not yet served, the drawer and the stock balances are as of now. No
/// cost or profit exists before costing (06.4).
/// </summary>
public sealed record DailyFigures(
    Guid BranchId,
    DateOnly BusinessDate,
    int OrdersBooked,
    long BookedValue,
    long GrossSales,
    long CashCollections,
    long PrepaymentsNotServed,
    long UnpaidServedSales,
    long? ExpectedDrawerCash,
    IReadOnlyList<BookedOrder> Bookings,
    IReadOnlyList<FigureLine> ServedLines,
    IReadOnlyList<CollectedPayment> Collections,
    IReadOnlyList<FigureLine> PrepaidOpenLines,
    IReadOnlyList<FigureLine> UnpaidServedLines,
    IReadOnlyList<DrawerEntry> DrawerEntries,
    IReadOnlyList<StockBalanceView> StockBalances);

public sealed record BookedOrder(Guid OrderId, long Number, int Ticket, long Total, DateTimeOffset CreatedAt);

public sealed record FigureLine(Guid LineId, Guid OrderId, long OrderNumber, string ItemName, string VariantName, int Quantity, long Amount, string Status);

public sealed record CollectedPayment(Guid PaymentId, Guid OrderId, long OrderNumber, string Method, long Amount, DateTimeOffset SucceededAt);

public sealed record DrawerEntry(Guid EntryId, string Type, long Amount, Guid? PaymentId, DateTimeOffset RecordedAt);
