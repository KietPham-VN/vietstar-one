using Microsoft.EntityFrameworkCore;

namespace Vietstar.Database.Persistence;

/// <summary>Foundation tables (audit, receipts, outbox). Reached through <see cref="DatabaseSession.Db{TContext}"/>.</summary>
public sealed class FoundationDbContext(DbContextOptions<FoundationDbContext> options) : DbContext(options)
{
    public DbSet<AuditRecordRow> AuditRecords => Set<AuditRecordRow>();
    public DbSet<OutboxEventRow> OutboxEvents => Set<OutboxEventRow>();
    public DbSet<ConsumerInboxRow> ConsumerInbox => Set<ConsumerInboxRow>();
    public DbSet<OutboxRegistryRow> OutboxRegistry => Set<OutboxRegistryRow>();

    protected override void OnModelCreating(ModelBuilder modelBuilder)
    {
        FoundationModel.Configure(modelBuilder);
        SnakeCaseNames.Apply(modelBuilder);
    }
}

/// <summary>Applies the foundation mappings; the schema-owning migrations context reuses it.</summary>
public static class FoundationModel
{
    public static void Configure(ModelBuilder modelBuilder) =>
        modelBuilder.ApplyConfigurationsFromAssembly(typeof(FoundationModel).Assembly);
}
