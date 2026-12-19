using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata.Builders;

namespace Vietstar.Operations.Persistence;

/// <summary>Mapping shared by the configuration rows that are edited with optimistic concurrency.</summary>
internal static class RowConventions
{
    /// <summary>
    /// A row keyed by an id the application generates, with its <c>Version</c> as the concurrency token and a
    /// <c>Name</c> unique across the table under <paramref name="nameKey"/>.
    /// </summary>
    public static void KeyedVersionedNamed<TRow>(EntityTypeBuilder<TRow> builder, string nameKey)
        where TRow : class
    {
        builder.HasKey("Id");
        builder.Property("Id").ValueGeneratedNever();
        builder.Property("Version").IsConcurrencyToken();
        builder.HasIndex("Name").IsUnique().HasDatabaseName(nameKey);
    }
}
