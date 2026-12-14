using Microsoft.EntityFrameworkCore;
using Vietstar.Database.Persistence;

namespace Vietstar.Catalog.Persistence;

/// <summary>The Catalog module's tables. Reached only through <c>DatabaseSession.Db&lt;CatalogDbContext&gt;()</c>.</summary>
public sealed class CatalogDbContext(DbContextOptions<CatalogDbContext> options) : DbContext(options)
{
    protected override void OnModelCreating(ModelBuilder modelBuilder)
    {
        CatalogModel.Configure(modelBuilder);
        SnakeCaseNames.Apply(modelBuilder);
    }
}

/// <summary>Applies the Catalog mappings; the schema-owning migrations context reuses it.</summary>
public static class CatalogModel
{
    public static void Configure(ModelBuilder modelBuilder) =>
        modelBuilder.ApplyConfigurationsFromAssembly(typeof(CatalogModel).Assembly);
}
