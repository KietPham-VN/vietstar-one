using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata.Builders;

namespace Vietstar.Operations.Branches.Persistence;

/// <summary>A table of one branch (BR-POS-091), deactivated, never deleted (BR-POS-095).</summary>
internal sealed class TableRow
{
    public Guid Id { get; set; }
    public Guid BranchId { get; set; }
    public string Code { get; set; } = string.Empty;
    public string Status { get; set; } = BranchStatus.Active;
    public long Version { get; set; }
    public DateTimeOffset CreatedAt { get; set; }
    public DateTimeOffset UpdatedAt { get; set; }
}

internal sealed class TableConfiguration : IEntityTypeConfiguration<TableRow>
{
    public const string CodeKey = "operations_tables_branch_code_key";

    public void Configure(EntityTypeBuilder<TableRow> builder)
    {
        builder.ToTable("operations_tables", t =>
        {
            t.HasCheckConstraint("operations_tables_code_check", "char_length(code) BETWEEN 1 AND 10");
            t.HasCheckConstraint("operations_tables_status_check", "status IN ('active', 'inactive')");
        });
        builder.HasKey(x => x.Id);
        builder.Property(x => x.Id).ValueGeneratedNever();
        builder.Property(x => x.Code).UseCollation("C");
        builder.Property(x => x.Version).IsConcurrencyToken();
        builder.HasIndex(x => new { x.BranchId, x.Code }).IsUnique().HasDatabaseName(CodeKey);
        builder.HasOne<BranchRow>().WithMany().HasForeignKey(x => x.BranchId)
            .HasConstraintName("operations_tables_branch_id_fkey").OnDelete(DeleteBehavior.Restrict);
    }
}
