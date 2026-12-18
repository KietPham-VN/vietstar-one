using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Design;
using Vietstar.Catalog.Persistence;
using Vietstar.Database.Persistence;
using Vietstar.Identity.Persistence;
using Vietstar.Operations.Persistence;

namespace Vietstar.Migrations;

/// <summary>
/// The union of every module's mappings. Only the migration tooling uses it; application code works with the
/// module contexts inside the pipeline transaction.
/// </summary>
public sealed class SchemaDbContext(DbContextOptions<SchemaDbContext> options) : DbContext(options)
{
    public const string HistoryTable = "__EFMigrationsHistory";

    protected override void OnModelCreating(ModelBuilder modelBuilder)
    {
        modelBuilder.HasPostgresExtension("pg_trgm").HasPostgresExtension("unaccent");
        FoundationModel.Configure(modelBuilder);
        IdentityModel.Configure(modelBuilder);
        CatalogModel.Configure(modelBuilder);
        OperationsModel.Configure(modelBuilder);
        SnakeCaseNames.Apply(modelBuilder);
    }

    public static DbContextOptions<SchemaDbContext> Options(string connectionString) =>
        new DbContextOptionsBuilder<SchemaDbContext>()
            .UseNpgsql(connectionString, npgsql => npgsql
                .MigrationsAssembly(typeof(SchemaDbContext).Assembly.GetName().Name)
                .MigrationsHistoryTable(HistoryTable)
                .CommandTimeout(600))
            .Options;
}

/// <summary>Lets <c>dotnet ef migrations add</c> build the model. It never connects.</summary>
public sealed class SchemaDbContextDesignTimeFactory : IDesignTimeDbContextFactory<SchemaDbContext>
{
    public SchemaDbContext CreateDbContext(string[] args) =>
        new(SchemaDbContext.Options("Host=localhost;Database=vietstar_design_time"));
}
