using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata.Builders;
using Vietstar.Operations.Branches.Persistence;
using Vietstar.Operations.Sales.Persistence;
using Vietstar.Operations.Shifts.Persistence;

namespace Vietstar.Operations.Payments.Persistence;

/// <summary>A payment of a whole order (BR-POS-096 to 099). Cash only in 06.1; amounts in whole VND.</summary>
internal sealed class PaymentRow
{
    public Guid Id { get; set; }
    public Guid BranchId { get; set; }
    public Guid OrderId { get; set; }
    public string Method { get; set; } = "cash";
    public string Status { get; set; } = "succeeded";
    public long Amount { get; set; }
    public long Received { get; set; }
    public long Change { get; set; }
    public Guid ShiftId { get; set; }
    public Guid CashierId { get; set; }
    public DateOnly BusinessDate { get; set; }
    public DateTimeOffset SucceededAt { get; set; }
}

internal sealed class PaymentConfiguration : IEntityTypeConfiguration<PaymentRow>
{
    public const string OneActiveKey = "operations_payments_one_active_per_order";

    public void Configure(EntityTypeBuilder<PaymentRow> builder)
    {
        builder.ToTable("operations_payments", t =>
        {
            t.HasCheckConstraint("operations_payments_method_check", "method IN ('cash')");
            t.HasCheckConstraint("operations_payments_status_check", "status IN ('succeeded')");
            t.HasCheckConstraint("operations_payments_amounts_check", "amount >= 0 AND received >= amount AND change = received - amount");
        });
        builder.HasKey(x => x.Id);
        builder.Property(x => x.Id).ValueGeneratedNever();
        // BR-POS-097: at most one pending or succeeded payment per order, enforced by the database.
        builder.HasIndex(x => x.OrderId).IsUnique().HasFilter("(status = ANY (ARRAY['pending'::text, 'succeeded'::text]))").HasDatabaseName(OneActiveKey);
        builder.HasIndex(x => new { x.BranchId, x.BusinessDate }).HasDatabaseName("operations_payments_branch_date");
        builder.HasOne<BranchRow>().WithMany().HasForeignKey(x => x.BranchId)
            .HasConstraintName("operations_payments_branch_id_fkey").OnDelete(DeleteBehavior.Restrict);
        builder.HasOne<OrderRow>().WithMany().HasForeignKey(x => x.OrderId)
            .HasConstraintName("operations_payments_order_id_fkey").OnDelete(DeleteBehavior.Restrict);
        builder.HasOne<ShiftRow>().WithMany().HasForeignKey(x => x.ShiftId)
            .HasConstraintName("operations_payments_shift_id_fkey").OnDelete(DeleteBehavior.Restrict);
    }
}
