using Vietstar.Database;
using Vietstar.Operations.Persistence;
using Vietstar.Operations.Shifts.Persistence;
using Vietstar.SharedKernel;

namespace Vietstar.Operations.Shifts;

/// <summary>The only writer of the drawer's cash ledger outside the shift area (BR-POS-134), in the caller's transaction.</summary>
internal static class CashLedger
{
    /// <summary>Records the cash of a succeeded payment in the shift's drawer; one entry per payment (unique index).</summary>
    public static async Task RecordSaleAsync(
        DatabaseSession session, Guid branch, Guid shift, Guid payment, long amount, Guid actor, DateTimeOffset now, CancellationToken cancellationToken)
    {
        var db = session.Db<OperationsDbContext>();
        db.Add(new CashEntryRow
        {
            Id = UuidV7.New(),
            BranchId = branch,
            ShiftId = shift,
            EntryType = CashEntryTypes.CashSale,
            Amount = amount,
            PaymentId = payment,
            RecordedAt = now,
            ActorId = actor,
        });
        await db.SaveChangesAsync(cancellationToken).ConfigureAwait(false);
    }
}
