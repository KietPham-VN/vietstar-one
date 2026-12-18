using Microsoft.EntityFrameworkCore;
using Vietstar.Database.Persistence;

namespace Vietstar.Operations.Persistence;

/// <summary>The Operations module's tables. Reached only through <c>DatabaseSession.Db&lt;OperationsDbContext&gt;()</c>.</summary>
public sealed class OperationsDbContext(DbContextOptions<OperationsDbContext> options) : DbContext(options)
{
    protected override void OnModelCreating(ModelBuilder modelBuilder)
    {
        OperationsModel.Configure(modelBuilder);
        SnakeCaseNames.Apply(modelBuilder);
    }
}

/// <summary>Applies the mappings of every area; the schema-owning migrations context reuses it.</summary>
public static class OperationsModel
{
    public static void Configure(ModelBuilder modelBuilder) =>
        modelBuilder.ApplyConfigurationsFromAssembly(typeof(OperationsModel).Assembly);
}
