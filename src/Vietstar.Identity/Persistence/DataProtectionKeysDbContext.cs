using Microsoft.AspNetCore.DataProtection.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore;
using Vietstar.Database.Persistence;

namespace Vietstar.Identity.Persistence;

/// <summary>
/// The Data Protection key ring store (table <c>identity_data_protection_keys</c>, created by the ExternalIdentity
/// migration). Used only by ASP.NET Core Data Protection, outside the request pipeline; the XML elements hold keys
/// encrypted with the key from <c>VIETSTAR_DATA_PROTECTION_KEY_FILE</c>.
/// </summary>
public sealed class DataProtectionKeysDbContext(DbContextOptions<DataProtectionKeysDbContext> options) : DbContext(options), IDataProtectionKeyContext
{
    public DbSet<DataProtectionKey> DataProtectionKeys => Set<DataProtectionKey>();

    protected override void OnModelCreating(ModelBuilder modelBuilder)
    {
        modelBuilder.ApplyConfiguration(new DataProtectionKeyConfiguration());
        SnakeCaseNames.Apply(modelBuilder);
    }
}
