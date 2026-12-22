using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata.Builders;
using Vietstar.Operations.Branches.Persistence;
using Vietstar.Operations.Menu.Persistence;
using Vietstar.Operations.Shifts.Persistence;

namespace Vietstar.Operations.Sales.Persistence;

/// <summary>A customer order of a branch (BR-POS-070 to 080). Takeaway only in 06.1; amounts in whole VND.</summary>
internal sealed class OrderRow
{
    public Guid Id { get; set; }
    public Guid BranchId { get; set; }
    public long Number { get; set; }
    public DateOnly BusinessDate { get; set; }
    public int Ticket { get; set; }
    public string ServiceMode { get; set; } = "takeaway";
    public string? Label { get; set; }
    public string PaymentStatus { get; set; } = PaymentStatuses.Unpaid;
    public long Total { get; set; }
    public Guid ShiftId { get; set; }
    public Guid CreatedBy { get; set; }
    public DateTimeOffset CreatedAt { get; set; }
    public DateTimeOffset UpdatedAt { get; set; }
    public long Version { get; set; }
}

internal static class PaymentStatuses
{
    public const string Unpaid = "unpaid";
    public const string Paid = "paid";
}

/// <summary>A line with the names and price stored when it was added (BR-POS-017) and its fulfillment state (BR-POS-074).</summary>
internal sealed class OrderLineRow
{
    public Guid Id { get; set; }
    public Guid OrderId { get; set; }
    public Guid BranchId { get; set; }
    public int LineNo { get; set; }
    public Guid VariantId { get; set; }
    public string ItemName { get; set; } = string.Empty;
    public string VariantName { get; set; } = string.Empty;
    public long UnitPrice { get; set; }
    public int Quantity { get; set; }
    public long Amount { get; set; }
    public string? Note { get; set; }
    public string Status { get; set; } = LineStatuses.Created;
    public DateTimeOffset CreatedAt { get; set; }
    public Guid CreatedBy { get; set; }
    public DateTimeOffset? PreparationStartedAt { get; set; }
    public Guid? PreparationStartedBy { get; set; }
    public Guid? RecipeId { get; set; }
    public DateTimeOffset? PreparedAt { get; set; }
    public Guid? PreparedBy { get; set; }
    public DateTimeOffset? ServedAt { get; set; }
    public Guid? ServedBy { get; set; }
    public DateOnly? ServedBusinessDate { get; set; }
    public long Version { get; set; }
}

/// <summary>A modifier on an order line, with the name and price stored when the line was added (BR-POS-017).</summary>
internal sealed class OrderLineModifierRow
{
    public Guid OrderLineId { get; set; }
    public int Position { get; set; }
    public Guid ModifierId { get; set; }
    public string Name { get; set; } = string.Empty;
    public long Price { get; set; }
}

internal static class LineStatuses
{
    public const string Created = "created";
    public const string Preparing = "preparing";
    public const string Prepared = "prepared";
    public const string Served = "served";
}

/// <summary>The last ticket number of a branch's business date (BR-POS-073).</summary>
internal sealed class OrderCounterRow
{
    public Guid BranchId { get; set; }
    public DateOnly BusinessDate { get; set; }
    public int LastTicket { get; set; }
}

internal sealed class OrderConfiguration : IEntityTypeConfiguration<OrderRow>
{
    public const string UnpaidIndex = "operations_orders_unpaid";

    public void Configure(EntityTypeBuilder<OrderRow> builder)
    {
        builder.ToTable("operations_orders", t =>
        {
            t.HasCheckConstraint("operations_orders_service_mode_check", "service_mode IN ('takeaway')");
            t.HasCheckConstraint("operations_orders_payment_status_check", "payment_status IN ('unpaid', 'paid')");
            t.HasCheckConstraint("operations_orders_label_check", "label IS NULL OR char_length(label) BETWEEN 1 AND 40");
            t.HasCheckConstraint("operations_orders_numbers_check", "number >= 1 AND ticket >= 1 AND total >= 0");
        });
        builder.HasKey(x => x.Id);
        builder.Property(x => x.Id).ValueGeneratedNever();
        builder.Property(x => x.Version).IsConcurrencyToken();
        builder.HasIndex(x => new { x.BranchId, x.Number }).IsUnique().HasDatabaseName("operations_orders_branch_number_key");
        builder.HasIndex(x => new { x.BranchId, x.BusinessDate, x.Ticket }).IsUnique().HasDatabaseName("operations_orders_branch_ticket_key");
        // The order board and the outstanding balances read the orders still owed, a handful beside a branch's history.
        builder.HasIndex(x => new { x.BranchId, x.Number }, UnpaidIndex).HasFilter("(payment_status = 'unpaid'::text)");
        builder.HasOne<BranchRow>().WithMany().HasForeignKey(x => x.BranchId)
            .HasConstraintName("operations_orders_branch_id_fkey").OnDelete(DeleteBehavior.Restrict);
        builder.HasOne<ShiftRow>().WithMany().HasForeignKey(x => x.ShiftId)
            .HasConstraintName("operations_orders_shift_id_fkey").OnDelete(DeleteBehavior.Restrict);
    }
}

internal sealed class OrderLineConfiguration : IEntityTypeConfiguration<OrderLineRow>
{
    public const string UnservedIndex = "operations_order_lines_unserved";

    public void Configure(EntityTypeBuilder<OrderLineRow> builder)
    {
        builder.ToTable("operations_order_lines", t =>
        {
            t.HasCheckConstraint("operations_order_lines_status_check", "status IN ('created', 'preparing', 'prepared', 'served')");
            t.HasCheckConstraint("operations_order_lines_quantity_check", "quantity BETWEEN 1 AND 99");
            t.HasCheckConstraint("operations_order_lines_amount_check", "unit_price >= 0 AND amount = unit_price * quantity");
            t.HasCheckConstraint("operations_order_lines_note_check", "note IS NULL OR char_length(note) BETWEEN 1 AND 140");
            t.HasCheckConstraint("operations_order_lines_served_check", "(status = 'served') = (served_at IS NOT NULL AND served_business_date IS NOT NULL)");
        });
        builder.HasKey(x => x.Id);
        builder.Property(x => x.Id).ValueGeneratedNever();
        builder.Property(x => x.Version).IsConcurrencyToken();
        builder.HasIndex(x => new { x.OrderId, x.LineNo }).IsUnique().HasDatabaseName("operations_order_lines_order_line_key");
        builder.HasIndex(x => new { x.BranchId, x.ServedBusinessDate }).HasDatabaseName("operations_order_lines_served");
        // The lines still to prepare or hand over: a line leaves this index when it is served.
        builder.HasIndex(x => new { x.BranchId, x.OrderId }, UnservedIndex).HasFilter("(status <> 'served'::text)");
        builder.HasOne<OrderRow>().WithMany().HasForeignKey(x => x.OrderId)
            .HasConstraintName("operations_order_lines_order_id_fkey").OnDelete(DeleteBehavior.Restrict);
        builder.HasOne<BranchRow>().WithMany().HasForeignKey(x => x.BranchId)
            .HasConstraintName("operations_order_lines_branch_id_fkey").OnDelete(DeleteBehavior.Restrict);
        builder.HasOne<VariantRow>().WithMany().HasForeignKey(x => x.VariantId)
            .HasConstraintName("operations_order_lines_variant_id_fkey").OnDelete(DeleteBehavior.Restrict);
    }
}

internal sealed class OrderLineModifierConfiguration : IEntityTypeConfiguration<OrderLineModifierRow>
{
    public void Configure(EntityTypeBuilder<OrderLineModifierRow> builder)
    {
        builder.ToTable("operations_order_line_modifiers", t =>
        {
            t.HasCheckConstraint("operations_order_line_modifiers_name_check", "char_length(name) BETWEEN 1 AND 60");
            t.HasCheckConstraint("operations_order_line_modifiers_price_check", "price BETWEEN 0 AND 100000000");
            t.HasCheckConstraint("operations_order_line_modifiers_position_check", "position >= 1");
        });
        builder.HasKey(x => new { x.OrderLineId, x.Position });
        builder.HasIndex(x => new { x.OrderLineId, x.ModifierId }).IsUnique().HasDatabaseName("operations_order_line_modifiers_modifier_key");
        builder.HasIndex(x => x.ModifierId).HasDatabaseName("operations_order_line_modifiers_modifier");
        builder.HasOne<OrderLineRow>().WithMany().HasForeignKey(x => x.OrderLineId)
            .HasConstraintName("operations_order_line_modifiers_order_line_id_fkey").OnDelete(DeleteBehavior.Restrict);
        builder.HasOne<ModifierRow>().WithMany().HasForeignKey(x => x.ModifierId)
            .HasConstraintName("operations_order_line_modifiers_modifier_id_fkey").OnDelete(DeleteBehavior.Restrict);
    }
}

internal sealed class OrderCounterConfiguration : IEntityTypeConfiguration<OrderCounterRow>
{
    public void Configure(EntityTypeBuilder<OrderCounterRow> builder)
    {
        builder.ToTable("operations_order_counters");
        builder.HasKey(x => new { x.BranchId, x.BusinessDate });
        builder.HasOne<BranchRow>().WithMany().HasForeignKey(x => x.BranchId)
            .HasConstraintName("operations_order_counters_branch_id_fkey").OnDelete(DeleteBehavior.Restrict);
    }
}
