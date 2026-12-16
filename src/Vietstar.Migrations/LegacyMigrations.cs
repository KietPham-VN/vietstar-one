using System.Text;

namespace Vietstar.Migrations;

/// <summary>One of the SQLx migrations the Rust implementation applied, embedded byte for byte.</summary>
public sealed record LegacyMigration(long Version, string Description, byte[] Sql)
{
    public string Text => Encoding.UTF8.GetString(Sql);
}

/// <summary>
/// The 11 SQLx migration files of the retired Rust release. <c>LegacyBaseline</c> replays them on an empty database;
/// nothing else reads them. They go when the migrations are squashed into one initial migration.
/// </summary>
public static class LegacyMigrations
{
    private const string Prefix = "legacy/";

    /// <summary>The 11 migrations, in version order.</summary>
    public static IReadOnlyList<LegacyMigration> All { get; } = Load();

    private static List<LegacyMigration> Load()
    {
        var assembly = typeof(LegacyMigrations).Assembly;
        var migrations = new List<LegacyMigration>();
        foreach (var name in assembly.GetManifestResourceNames().Where(static n => n.StartsWith(Prefix, StringComparison.Ordinal)))
        {
            using var stream = assembly.GetManifestResourceStream(name)
                ?? throw new InvalidOperationException($"missing embedded migration {name}");
            using var buffer = new MemoryStream();
            stream.CopyTo(buffer);
            var file = name[Prefix.Length..^".sql".Length];
            var separator = file.IndexOf('_', StringComparison.Ordinal);
            // SQLx: "<version>_<description>.sql", description with underscores shown as spaces.
            migrations.Add(new LegacyMigration(
                long.Parse(file[..separator], System.Globalization.CultureInfo.InvariantCulture),
                file[(separator + 1)..].Replace('_', ' '),
                buffer.ToArray()));
        }
        migrations.Sort(static (a, b) => a.Version.CompareTo(b.Version));
        return migrations;
    }
}
