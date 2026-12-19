using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata.Builders;

namespace Vietstar.Operations.Persistence;

/// <summary>Mapping shared by the configuration rows that are edited with optimistic concurrency.</summary>
internal static class RowConventions
{
    /// <summary>A row keyed by an id the application generates, with its <c>Version</c> as the concurrency token.</summary>
    public static void KeyedVersioned<TRow>(EntityTypeBuilder<TRow> builder)
        where TRow : class
    {
        builder.HasKey("Id");
        builder.Property("Id").ValueGeneratedNever();
        builder.Property("Version").IsConcurrencyToken();
    }

    /// <summary>
    /// A <see cref="KeyedVersioned{TRow}"/> row with a <c>Name</c> unique across the table under
    /// <paramref name="nameKey"/>.
    /// </summary>
    public static void KeyedVersionedNamed<TRow>(EntityTypeBuilder<TRow> builder, string nameKey)
        where TRow : class
    {
        KeyedVersioned(builder);
        builder.HasIndex("Name").IsUnique().HasDatabaseName(nameKey);
    }
}
