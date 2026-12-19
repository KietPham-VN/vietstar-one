using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata.Builders;

namespace Vietstar.Database.Persistence;

// Mappings mirror 213da57:crates/database/migrations exactly. CHECK constraints are declared with their database
// names so the model documents them; the legacy baseline migration creates them.

internal sealed class AuditRecordConfiguration : IEntityTypeConfiguration<AuditRecordRow>
{
    public void Configure(EntityTypeBuilder<AuditRecordRow> builder)
    {
        builder.ToTable("audit_records", t =>
        {
            t.HasCheckConstraint("audit_records_outcome_check", "outcome IN ('succeeded', 'denied')");
            t.HasCheckConstraint("audit_records_reason_code_check", "reason_code ~ '^[a-z][a-z0-9_]{0,49}$'");
            t.HasCheckConstraint("audit_records_note_check", "char_length(note) BETWEEN 1 AND 200");
            t.HasCheckConstraint("audit_records_detail_check", "jsonb_typeof(detail) = 'object' AND octet_length(detail::text) <= 4096");
        });
        builder.HasKey(x => x.Id);
        builder.Property(x => x.Outcome).UseCollation("C").HasDefaultValue("succeeded");
        builder.Property(x => x.ReasonCode).UseCollation("C");
        builder.Property(x => x.Detail).HasColumnType("jsonb");
        builder.Property(x => x.Id).ValueGeneratedNever();
        builder.Property(x => x.Action).UseCollation("C");
        builder.Property(x => x.ResourceType).UseCollation("C");
        builder.HasIndex(x => new { x.ResourceType, x.ResourceId, x.OccurredAt, x.Id })
            .HasDatabaseName("audit_records_resource_history").IsDescending(false, false, true, true);
        builder.HasIndex(x => new { x.RequestId, x.OccurredAt, x.Id }).HasDatabaseName("audit_records_request_history");
        builder.HasIndex(x => new { x.OccurredAt, x.Id }).HasDatabaseName("audit_records_recent").IsDescending(true, true);
        builder.HasIndex(x => new { x.BranchId, x.OccurredAt, x.Id }).HasDatabaseName("audit_records_branch_recent")
            .IsDescending(false, true, true).HasFilter("branch_id IS NOT NULL");
    }
}

internal sealed class CommandReceiptConfiguration : IEntityTypeConfiguration<CommandReceiptRow>
{
    public void Configure(EntityTypeBuilder<CommandReceiptRow> builder)
    {
        builder.ToTable("command_idempotency");
        builder.HasKey(x => new { x.CallerId, x.Command, x.KeyHash });
        builder.Property(x => x.Command).UseCollation("C");
        builder.Property(x => x.Response).HasColumnType("jsonb");
        builder.HasIndex(x => new { x.ExpiresAt, x.CallerId, x.Command, x.KeyHash }).HasDatabaseName("command_idempotency_expiration");
    }
}

internal sealed class OutboxEventConfiguration : IEntityTypeConfiguration<OutboxEventRow>
{
    public void Configure(EntityTypeBuilder<OutboxEventRow> builder)
    {
        builder.ToTable("outbox_events");
        builder.HasKey(x => x.EventId);
        builder.Property(x => x.EventId).ValueGeneratedNever();
        builder.Property(x => x.Payload).HasColumnType("jsonb");
        builder.Property(x => x.State).HasDefaultValue("pending");
        builder.Property(x => x.AttemptCount).HasDefaultValue(0);
        builder.Property(x => x.NextAttemptAt).HasDefaultValueSql("clock_timestamp()");
        builder.Property(x => x.ReplayCount).HasDefaultValue(0);
        builder.HasIndex(x => new { x.EventType, x.SchemaVersion, x.NextAttemptAt, x.EventId })
            .HasDatabaseName("outbox_pending_idx").HasFilter("state = 'pending'::text");
        builder.HasIndex(x => new { x.EventType, x.SchemaVersion, x.LeaseExpiresAt, x.EventId })
            .HasDatabaseName("outbox_expired_leases_idx").HasFilter("state = 'processing'::text");
        builder.HasIndex(x => new { x.AggregateType, x.AggregateId, x.AggregateVersion, x.EventId })
            .HasDatabaseName("outbox_unfinished_aggregate_idx").HasFilter("state <> ALL (ARRAY['completed'::text, 'skipped'::text])");
        builder.HasIndex(x => new { x.ProcessedAt, x.EventId })
            .HasDatabaseName("outbox_finished_retention_idx").HasFilter("state = ANY (ARRAY['completed'::text, 'skipped'::text])");
        builder.HasIndex(x => new { x.CreatedAt, x.EventId })
            .HasDatabaseName("outbox_unattempted_retention_idx").HasFilter("state = 'pending'::text AND attempt_count = 0");
    }
}

internal sealed class ConsumerInboxConfiguration : IEntityTypeConfiguration<ConsumerInboxRow>
{
    public void Configure(EntityTypeBuilder<ConsumerInboxRow> builder)
    {
        builder.ToTable("consumer_inbox");
        builder.HasKey(x => new { x.ConsumerName, x.EventId });
        builder.Property(x => x.ProcessedAt).HasDefaultValueSql("clock_timestamp()");
        builder.HasOne<OutboxEventRow>().WithMany().HasForeignKey(x => x.EventId).HasConstraintName("consumer_inbox_event_id_fkey");
        builder.HasIndex(x => x.EventId).HasDatabaseName("consumer_inbox_event_idx");
    }
}

internal sealed class OutboxRegistryConfiguration : IEntityTypeConfiguration<OutboxRegistryRow>
{
    public void Configure(EntityTypeBuilder<OutboxRegistryRow> builder)
    {
        builder.ToTable("outbox_registry");
        builder.HasKey(x => x.Singleton);
        builder.Property(x => x.Singleton).HasDefaultValue(true).ValueGeneratedNever();
        builder.Property(x => x.Generation).HasDefaultValue(1L);
        builder.Property(x => x.UpdatedAt).HasDefaultValueSql("clock_timestamp()");
    }
}
