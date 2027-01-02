using System.Reflection;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using Microsoft.EntityFrameworkCore.Migrations.Operations;
using Vietstar.TestSupport;

namespace Vietstar.Migrations.Tests;

/// <summary>
/// Expand/contract classification of migrations, which the blue-green deploy relies on
/// (vietstar-docs:blue-green): a pending contraction blocks a switch while the previous release serves traffic,
/// and an applied one blocks rolling back past it.
/// </summary>
public sealed class SchemaCompatibilityTests
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    [Fact]
    public void Every_migration_of_this_release_is_classified_without_problems()
    {
        var phases = SchemaCompatibility.Classify();

        Assert.NotEmpty(phases);
        Assert.All(phases, phase => Assert.True(phase.Problems.Count == 0, $"{phase.Id}: {string.Join("; ", phase.Problems)}"));
        Assert.Equal(
            [("20261213173853_LegacyBaseline", SchemaPhase.Contract), ("20261213180643_ExternalIdentity", SchemaPhase.Expand),
             ("20261215174039_RetireRustCompatibility", SchemaPhase.Contract)],
            phases.Take(3).Select(phase => (phase.Id, phase.Phase)));
    }

    [Fact]
    public void Additive_operations_are_an_undeclared_expansion()
    {
        var phase = Classify<IUndeclared>(
            new CreateTableOperation { Name = "catalog_tags" },
            new AddPrimaryKeyOperation { Table = "catalog_tags", Name = "pk_catalog_tags", Columns = ["id"] },
            new CreateIndexOperation { Table = "catalog_tags", Name = "ux_catalog_tags_name", Columns = ["name"], IsUnique = true },
            new AddColumnOperation { Table = "catalog_products", Name = "subtitle", ClrType = typeof(string), IsNullable = true },
            new AddColumnOperation { Table = "catalog_products", Name = "rank", ClrType = typeof(int), DefaultValue = 0 },
            new CreateIndexOperation { Table = "catalog_products", Name = "ix_catalog_products_rank", Columns = ["rank"] },
            new DropIndexOperation { Table = "catalog_products", Name = "ix_old" });

        Assert.Equal((SchemaPhase.Expand, false), (phase.Phase, phase.Declared));
        Assert.Empty(phase.Problems);
    }

    [Theory]
    [InlineData("drop-column")]
    [InlineData("rename-column")]
    [InlineData("required-column")]
    [InlineData("drop-table")]
    public void Breaking_operations_are_a_contraction_that_must_be_declared(string kind)
    {
        MigrationOperation operation = kind switch
        {
            "drop-column" => new DropColumnOperation { Table = "catalog_products", Name = "subtitle" },
            "rename-column" => new RenameColumnOperation { Table = "catalog_products", Name = "subtitle", NewName = "tagline" },
            "required-column" => new AddColumnOperation { Table = "catalog_products", Name = "rank", ClrType = typeof(int), IsNullable = false },
            _ => new DropTableOperation { Name = "catalog_tags" },
        };

        var undeclared = Classify<IUndeclared>(operation);
        var declared = Classify<DeclaredContract>(operation);
        var claimedExpand = Classify<DeclaredExpand>(operation);

        Assert.Equal(SchemaPhase.Contract, undeclared.Phase);
        Assert.Contains("undeclared contraction", Assert.Single(undeclared.Problems), StringComparison.Ordinal);
        Assert.Equal((SchemaPhase.Contract, true), (declared.Phase, declared.Declared));
        Assert.Empty(declared.Problems);
        // An expansion cannot be claimed for something that breaks the previous release.
        Assert.Equal(SchemaPhase.Contract, claimedExpand.Phase);
        Assert.Contains("declared expand", Assert.Single(claimedExpand.Problems), StringComparison.Ordinal);
    }

    [Fact]
    public void Raw_sql_and_constraints_on_existing_tables_need_a_declaration()
    {
        var sql = Classify<IUndeclared>(new SqlOperation { Sql = "UPDATE catalog_products SET rank = 1" });
        var unique = Classify<IUndeclared>(new CreateIndexOperation { Table = "catalog_products", Name = "ux", Columns = ["slug"], IsUnique = true });
        var declared = Classify<DeclaredExpand>(new SqlOperation { Sql = "ALTER TABLE t DROP CONSTRAINT c" });

        Assert.Equal(SchemaPhase.Contract, sql.Phase);
        Assert.Contains("cannot classify", Assert.Single(sql.Problems), StringComparison.Ordinal);
        Assert.Equal(SchemaPhase.Contract, unique.Phase);
        Assert.Single(unique.Problems);
        Assert.Equal((SchemaPhase.Expand, true), (declared.Phase, declared.Declared));
        Assert.Empty(declared.Problems);
    }

    [Fact]
    public async Task Migrate_plan_names_the_pending_contraction()
    {
        await using var database = await TestDatabase.CreateEmptyAsync(Ct);
        await using (var context = new SchemaDbContext(SchemaDbContext.Options(database.ConnectionString)))
        {
            await context.GetService<IMigrator>().MigrateAsync("20261213180643_ExternalIdentity", cancellationToken: Ct);
        }

        using var plan = JsonDocument.Parse(SchemaPlan.Json(await SchemaMigrator.StatusAsync(database.ConnectionString, Ct), SchemaCompatibility.Classify()));
        var root = plan.RootElement;

        Assert.Equal("Managed", root.GetProperty("state").GetString());
        Assert.True(root.GetProperty("compatible").GetBoolean());
        // The Operations and catalog lead migrations are pending too, and as expansions they are not in pendingContract.
        Assert.Equal(["20261215174039_RetireRustCompatibility", "20261218142955_OperationsSlice", "20261219041404_OperationsBranchAccess", "20261219075940_OperationsMenuAndTables", "20261219083724_OperationsIngredientsAndRecipes", "20261220055635_CatalogLeads", "20261222015934_OperationsActiveOrderIndexes", "20261224150000_OperationsStockHistoryOrder", "20261229151258_CatalogBusinessSchedule", "20261231124540_CatalogWebpRenditions", "20270102034037_OperationsCoffeeBatches"], root.GetProperty("pending").EnumerateArray().Select(id => id.GetString()));
        Assert.Equal(["20261215174039_RetireRustCompatibility", "20270102034037_OperationsCoffeeBatches"], root.GetProperty("pendingContract").EnumerateArray().Select(id => id.GetString()));
        var external = root.GetProperty("migrations").EnumerateArray().Single(entry => entry.GetProperty("id").GetString() == "20261213180643_ExternalIdentity");
        Assert.Equal(("expand", true), (external.GetProperty("phase").GetString(), external.GetProperty("applied").GetBoolean()));
    }

    private static MigrationPhase Classify<T>(params MigrationOperation[] operations) =>
        SchemaCompatibility.Classify("20990101000000_Test", typeof(T).GetTypeInfo(), operations);

    private interface IUndeclared;

    [SchemaPhase(SchemaPhase.Contract, "test contraction")]
    private sealed class DeclaredContract;

    [SchemaPhase(SchemaPhase.Expand, "test expansion")]
    private sealed class DeclaredExpand;
}
