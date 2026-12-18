using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata.Builders;
using Vietstar.Operations.Branches.Persistence;

namespace Vietstar.Operations.Shifts.Persistence;

/// <summary>A cash-drawer shift of a branch (BR-POS-131). At most one is open per branch.</summary>
internal sealed class ShiftRow
{
    public Guid Id { get; set; }
    public Guid BranchId { get; set; }
    public string Status { get; set; } = ShiftStatus.Open;
    public DateOnly BusinessDate { get; set; }
    public DateTimeOffset OpenedAt { get; set; }
    public Guid OpenedBy { get; set; }
    public long OpeningCash { get; set; }
    public long Version { get; set; }
}

internal static class ShiftStatus
{
    public const string Open = "open";
}

internal sealed class ShiftParticipantRow
{
    public Guid ShiftId { get; set; }
    public Guid UserId { get; set; }
    public DateTimeOffset JoinedAt { get; set; }
}

/// <summary>One entry of a shift's cash ledger, in whole VND (BR-POS-134).</summary>
internal sealed class CashEntryRow
{
    public Guid Id { get; set; }
    public Guid BranchId { get; set; }
    public Guid ShiftId { get; set; }
    public string EntryType { get; set; } = string.Empty;
    public long Amount { get; set; }
    public Guid? PaymentId { get; set; }
    public DateTimeOffset RecordedAt { get; set; }
    public Guid ActorId { get; set; }
}

internal static class CashEntryTypes
{
    public const string Opening = "opening";
    public const string CashSale = "cash_sale";
}

internal sealed class ShiftConfiguration : IEntityTypeConfiguration<ShiftRow>
{
    public const string OpenKey = "operations_shifts_one_open_per_branch";

    public void Configure(EntityTypeBuilder<ShiftRow> builder)
    {
        builder.ToTable("operations_shifts", t =>
        {
            t.HasCheckConstraint("operations_shifts_status_check", "status IN ('open')");
            t.HasCheckConstraint("operations_shifts_opening_cash_check", "opening_cash BETWEEN 0 AND 10000000000");
        });
        builder.HasKey(x => x.Id);
        builder.Property(x => x.Id).ValueGeneratedNever();
        builder.Property(x => x.Version).IsConcurrencyToken();
        builder.HasIndex(x => x.BranchId).IsUnique().HasFilter("(status = 'open'::text)").HasDatabaseName(OpenKey);
        builder.HasOne<BranchRow>().WithMany().HasForeignKey(x => x.BranchId)
            .HasConstraintName("operations_shifts_branch_id_fkey").OnDelete(DeleteBehavior.Restrict);
    }
}

internal sealed class ShiftParticipantConfiguration : IEntityTypeConfiguration<ShiftParticipantRow>
{
    public void Configure(EntityTypeBuilder<ShiftParticipantRow> builder)
    {
        builder.ToTable("operations_shift_participants");
        builder.HasKey(x => new { x.ShiftId, x.UserId });
        builder.HasOne<ShiftRow>().WithMany().HasForeignKey(x => x.ShiftId)
            .HasConstraintName("operations_shift_participants_shift_id_fkey").OnDelete(DeleteBehavior.Restrict);
    }
}

internal sealed class CashEntryConfiguration : IEntityTypeConfiguration<CashEntryRow>
{
    public void Configure(EntityTypeBuilder<CashEntryRow> builder)
    {
        builder.ToTable("operations_cash_entries", t =>
        {
            t.HasCheckConstraint("operations_cash_entries_type_check", "entry_type IN ('opening', 'cash_sale')");
            t.HasCheckConstraint("operations_cash_entries_amount_check", "amount >= 0 AND (entry_type <> 'cash_sale' OR payment_id IS NOT NULL)");
        });
        builder.HasKey(x => x.Id);
        builder.Property(x => x.Id).ValueGeneratedNever();
        builder.HasIndex(x => new { x.ShiftId, x.Id }).HasDatabaseName("operations_cash_entries_shift");
        builder.HasIndex(x => x.PaymentId).IsUnique().HasFilter("(payment_id IS NOT NULL)").HasDatabaseName("operations_cash_entries_payment_key");
        builder.HasOne<BranchRow>().WithMany().HasForeignKey(x => x.BranchId)
            .HasConstraintName("operations_cash_entries_branch_id_fkey").OnDelete(DeleteBehavior.Restrict);
        builder.HasOne<ShiftRow>().WithMany().HasForeignKey(x => x.ShiftId)
            .HasConstraintName("operations_cash_entries_shift_id_fkey").OnDelete(DeleteBehavior.Restrict);
    }
}
