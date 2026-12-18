using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata.Builders;

namespace Vietstar.Operations.Branches.Persistence;

internal sealed class BranchRow
{
    public Guid Id { get; set; }
    public string Code { get; set; } = string.Empty;
    public string Name { get; set; } = string.Empty;
    public string Address { get; set; } = string.Empty;
    public string TimeZone { get; set; } = BusinessDate.TimeZone;
    public string Status { get; set; } = BranchStatus.Active;
    /// <summary>The last order number issued at the branch (BR-POS-073); advanced under the row's lock.</summary>
    public long LastOrderNumber { get; set; }
    public long Version { get; set; }
    public DateTimeOffset CreatedAt { get; set; }
    public DateTimeOffset UpdatedAt { get; set; }
}

internal static class BranchStatus
{
    public const string Active = "active";
    public const string Inactive = "inactive";
}

internal sealed class BranchConfiguration : IEntityTypeConfiguration<BranchRow>
{
    public const string CodeKey = "operations_branches_code_key";

    public void Configure(EntityTypeBuilder<BranchRow> builder)
    {
        builder.ToTable("operations_branches", t =>
        {
            t.HasCheckConstraint("operations_branches_code_check", "code ~ '^[A-Z0-9]{2,10}$'");
            t.HasCheckConstraint("operations_branches_text_check", "char_length(name) BETWEEN 1 AND 100 AND char_length(address) BETWEEN 1 AND 300");
            t.HasCheckConstraint("operations_branches_time_zone_check", "time_zone = 'Asia/Ho_Chi_Minh'");
            t.HasCheckConstraint("operations_branches_status_check", "status IN ('active', 'inactive')");
            t.HasCheckConstraint("operations_branches_last_order_number_check", "last_order_number >= 0");
        });
        builder.HasKey(x => x.Id);
        builder.Property(x => x.Id).ValueGeneratedNever();
        builder.Property(x => x.Code).UseCollation("C");
        builder.Property(x => x.Version).IsConcurrencyToken();
        builder.HasIndex(x => x.Code).IsUnique().HasDatabaseName(CodeKey);
    }
}
