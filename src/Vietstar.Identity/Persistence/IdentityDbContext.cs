using Microsoft.EntityFrameworkCore;
using Vietstar.Database.Persistence;

namespace Vietstar.Identity.Persistence;

/// <summary>The Identity module's tables. Reached only through <c>DatabaseSession.Db&lt;IdentityDbContext&gt;()</c>.</summary>
public sealed class IdentityDbContext(DbContextOptions<IdentityDbContext> options) : DbContext(options)
{
    protected override void OnModelCreating(ModelBuilder modelBuilder)
    {
        IdentityModel.Configure(modelBuilder);
        SnakeCaseNames.Apply(modelBuilder);
        PostgresFunctions.Register(modelBuilder);
    }
}

/// <summary>Applies the Identity mappings; the schema-owning migrations context reuses it.</summary>
public static class IdentityModel
{
    public static void Configure(ModelBuilder modelBuilder) =>
        modelBuilder.ApplyConfigurationsFromAssembly(typeof(IdentityModel).Assembly);
}
