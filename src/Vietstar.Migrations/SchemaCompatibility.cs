using System.Reflection;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using Microsoft.EntityFrameworkCore.Migrations.Operations;

namespace Vietstar.Migrations;

/// <summary>
/// What a migration does to the release that runs before it (expand/contract). A blue-green deploy migrates while
/// the previous release still serves traffic and stays ready for rollback, so it needs every pending migration to be
/// an expansion that the previous release tolerates. A contraction (drops, renames, new constraints on existing data,
/// required columns, type changes) ships in a later release, once no running or retained release needs what it removes.
/// </summary>
public enum SchemaPhase
{
    /// <summary>The previous release keeps working: new tables, nullable or defaulted columns, relaxed constraints.</summary>
    Expand,

    /// <summary>The previous release may break: it must no longer run, and rolling back past it is refused.</summary>
    Contract,
}

/// <summary>
/// Declares a migration's phase when its operations cannot be classified automatically (raw SQL, altered columns,
/// constraints on existing tables). Declaring <see cref="SchemaPhase.Expand"/> on a migration that drops or renames
/// anything is refused (<see cref="SchemaCompatibility"/>, tested in <c>Vietstar.Migrations.Tests</c>).
/// </summary>
[AttributeUsage(AttributeTargets.Class, AllowMultiple = false, Inherited = false)]
public sealed class SchemaPhaseAttribute(SchemaPhase phase, string reason) : Attribute
{
    public SchemaPhase Phase { get; } = phase;

    public string Reason { get; } = reason;
}

/// <summary>One migration of this release, classified.</summary>
/// <param name="Id">The migration id, e.g. <c>20261215174039_RetireRustCompatibility</c>.</param>
/// <param name="Phase">Expand or contract; an undeclared migration counts as contract (fail closed).</param>
/// <param name="Declared">True when <see cref="SchemaPhaseAttribute"/> set the phase.</param>
/// <param name="Problems">Why the classification is invalid; empty for a valid one.</param>
public sealed record MigrationPhase(string Id, SchemaPhase Phase, bool Declared, IReadOnlyList<string> Problems);

/// <summary>Classifies this release's migrations from their <c>Up</c> operations and declarations.</summary>
public static class SchemaCompatibility
{
    /// <summary>Every migration of this release in order, classified. Builds the operations only; never connects.</summary>
    public static IReadOnlyList<MigrationPhase> Classify()
    {
        using var context = new SchemaDbContext(SchemaDbContext.Options("Host=localhost;Database=vietstar_classify"));
        var assembly = context.GetService<IMigrationsAssembly>();
        var provider = context.Database.ProviderName ?? throw new InvalidOperationException("no database provider");
        return assembly.Migrations
            .OrderBy(pair => pair.Key, StringComparer.Ordinal)
            .Select(pair => Classify(pair.Key, pair.Value, assembly.CreateMigration(pair.Value, provider).UpOperations))
            .ToList();
    }

    /// <summary>Classifies one migration from its operations and its (optional) declaration.</summary>
    public static MigrationPhase Classify(string id, TypeInfo type, IReadOnlyList<MigrationOperation> operations)
    {
        ArgumentNullException.ThrowIfNull(type);
        ArgumentNullException.ThrowIfNull(operations);
        var created = operations.OfType<CreateTableOperation>().Select(table => Key(table.Schema, table.Name)).ToHashSet(StringComparer.Ordinal);
        var breaking = new List<string>();
        var undecidable = new List<string>();
        foreach (var operation in operations)
        {
            switch (Kind(operation, created))
            {
                case OperationKind.Breaking: breaking.Add(Describe(operation)); break;
                case OperationKind.Undecidable: undecidable.Add(Describe(operation)); break;
            }
        }
        var declaration = type.GetCustomAttribute<SchemaPhaseAttribute>();
        var problems = new List<string>();
        if (declaration is null)
        {
            if (breaking.Count > 0)
            {
                return new MigrationPhase(id, SchemaPhase.Contract, false, [$"undeclared contraction: {string.Join(", ", breaking)}; add [SchemaPhase(SchemaPhase.Contract, reason)]"]);
            }
            if (undecidable.Count > 0)
            {
                return new MigrationPhase(id, SchemaPhase.Contract, false, [$"cannot classify {string.Join(", ", undecidable)}; add [SchemaPhase(...)] with the reason"]);
            }
            return new MigrationPhase(id, SchemaPhase.Expand, false, []);
        }
        if (string.IsNullOrWhiteSpace(declaration.Reason))
        {
            problems.Add("the declaration needs a reason");
        }
        if (declaration.Phase == SchemaPhase.Expand && breaking.Count > 0)
        {
            problems.Add($"declared expand but breaks the previous release: {string.Join(", ", breaking)}");
            return new MigrationPhase(id, SchemaPhase.Contract, true, problems);
        }
        return new MigrationPhase(id, declaration.Phase, true, problems);
    }

    private enum OperationKind
    {
        Expand,
        Breaking,
        Undecidable,
    }

    private static OperationKind Kind(MigrationOperation operation, HashSet<string> created) => operation switch
    {
        // Nothing the previous release reads or writes changes.
        EnsureSchemaOperation or CreateTableOperation or CreateSequenceOperation => OperationKind.Expand,
        // Its inserts leave the column out: it must accept NULL or have a default.
        AddColumnOperation column when column.IsNullable || column.DefaultValue is not null || column.DefaultValueSql is not null
            || column.ComputedColumnSql is not null => OperationKind.Expand,
        // A plain index never refuses a write; a unique one, or a constraint, only on a table the migration creates.
        CreateIndexOperation index when !index.IsUnique || created.Contains(Key(index.Schema, index.Table)) => OperationKind.Expand,
        AddForeignKeyOperation key when created.Contains(Key(key.Schema, key.Table)) => OperationKind.Expand,
        AddPrimaryKeyOperation key when created.Contains(Key(key.Schema, key.Table)) => OperationKind.Expand,
        AddUniqueConstraintOperation key when created.Contains(Key(key.Schema, key.Table)) => OperationKind.Expand,
        AddCheckConstraintOperation check when created.Contains(Key(check.Schema, check.Table)) => OperationKind.Expand,
        // Removing or renaming an index or a constraint never breaks the previous release's statements.
        DropIndexOperation or RenameIndexOperation or DropForeignKeyOperation or DropCheckConstraintOperation
            or DropUniqueConstraintOperation => OperationKind.Expand,
        // Whatever the previous release reads may be gone or renamed, and its inserts would miss a required column.
        DropTableOperation or DropColumnOperation or DropSchemaOperation or DropSequenceOperation or DropPrimaryKeyOperation
            or RenameTableOperation or RenameColumnOperation or RenameSequenceOperation or AddColumnOperation => OperationKind.Breaking,
        // Raw SQL, altered columns and tables, data operations: only the author knows.
        _ => OperationKind.Undecidable,
    };

    private static string Key(string? schema, string table) => $"{schema ?? "public"}.{table}";

    private static string Describe(MigrationOperation operation) => operation switch
    {
        DropTableOperation drop => $"drop table {drop.Name}",
        DropColumnOperation drop => $"drop column {drop.Table}.{drop.Name}",
        RenameTableOperation rename => $"rename table {rename.Name}",
        RenameColumnOperation rename => $"rename column {rename.Table}.{rename.Name}",
        AddColumnOperation add => $"add required column {add.Table}.{add.Name} without a default",
        AlterColumnOperation alter => $"alter column {alter.Table}.{alter.Name}",
        SqlOperation => "raw SQL",
        _ => operation.GetType().Name.Replace("Operation", string.Empty, StringComparison.Ordinal),
    };
}

/// <summary>
/// The deploy plan <c>vietstar-admin migrate-plan</c> prints as JSON: where the database stands and every migration
/// this release knows with its phase. The DEMO deploy reads it to refuse contractions during a blue-green switch and
/// rollbacks across them (<c>infra/scripts/demo/slots.ps1</c>).
/// </summary>
public static class SchemaPlan
{
    public static string Json(SchemaStatus status, IReadOnlyList<MigrationPhase> phases)
    {
        ArgumentNullException.ThrowIfNull(status);
        ArgumentNullException.ThrowIfNull(phases);
        using var buffer = new MemoryStream();
        using (var json = new System.Text.Json.Utf8JsonWriter(buffer))
        {
            json.WriteStartObject();
            json.WriteString("state", status.State.ToString());
            json.WriteBoolean("compatible", status.Compatible);
            WriteList(json, "pending", status.Pending);
            WriteList(json, "unknown", status.Unknown);
            WriteList(json, "pendingContract", phases.Where(phase => phase.Phase == SchemaPhase.Contract && status.Pending.Contains(phase.Id)).Select(phase => phase.Id).ToList());
            json.WriteStartArray("migrations");
            foreach (var phase in phases)
            {
                json.WriteStartObject();
                json.WriteString("id", phase.Id);
                json.WriteString("phase", phase.Phase == SchemaPhase.Expand ? "expand" : "contract");
                json.WriteBoolean("applied", status.Applied.Contains(phase.Id));
                json.WriteEndObject();
            }
            json.WriteEndArray();
            json.WriteEndObject();
        }
        return System.Text.Encoding.UTF8.GetString(buffer.ToArray());
    }

    private static void WriteList(System.Text.Json.Utf8JsonWriter json, string name, IEnumerable<string> values)
    {
        json.WriteStartArray(name);
        foreach (var value in values)
        {
            json.WriteStringValue(value);
        }
        json.WriteEndArray();
    }
}
