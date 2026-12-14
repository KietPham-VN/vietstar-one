using System.Text.RegularExpressions;

namespace Vietstar.Architecture.Tests;

/// <summary>
/// Only the command/query pipeline (DatabaseSession and the pipeline behaviors) and the components that own their
/// own transactions by design (outbox engine, schema migrator) may begin, commit or roll back transactions.
/// Handlers, transport and hosts never do.
/// </summary>
public sealed partial class TransactionOwnershipTests
{
    [GeneratedRegex(@"^(?:(Npgsql\.NpgsqlTransaction|System\.Data\.Common\.DbTransaction|Microsoft\.EntityFrameworkCore\.Storage\.IDbContextTransaction)::(Commit|Rollback|Save|Release)"
        + @"|(Npgsql\.NpgsqlConnection|System\.Data\.Common\.DbConnection)::BeginTransaction"
        + @"|Microsoft\.EntityFrameworkCore\.(Infrastructure\.DatabaseFacade|RelationalDatabaseFacadeExtensions)::(BeginTransaction|CommitTransaction|RollbackTransaction|UseTransaction|EnlistTransaction))")]
    private static partial Regex TransactionControl();

    private static readonly string[] OwnerAssemblies = ["Vietstar.Outbox", "Vietstar.Migrations"];

    private static bool IsOwner(Type type) =>
        OwnerAssemblies.Contains(type.Assembly.GetName().Name)
        || Outermost(type).FullName is "Vietstar.Database.DatabaseSession"
        || Outermost(type).Namespace == "Vietstar.Database.Pipeline";

    private static Type Outermost(Type type)
    {
        while (type.DeclaringType is not null)
        {
            type = type.DeclaringType;
        }
        return type;
    }

    [Fact]
    public void Only_the_pipeline_controls_transactions()
    {
        var violations = Production.Assemblies.SelectMany(IlCalls.Of)
            .Where(call => TransactionControl().IsMatch(call.Callee) && !IsOwner(call.Caller))
            .Select(call => $"{Outermost(call.Caller).FullName} calls {call.Callee}")
            .Distinct()
            .ToArray();
        Assert.Empty(violations);
    }

    [Fact]
    public void The_rule_sees_the_pipeline_commit()
    {
        // Guards against a vacuous rule: the pipeline's own commit and begin must be visible to the scanner.
        var session = Production.Assemblies.Single(a => a.GetName().Name == "Vietstar.Database");
        var calls = IlCalls.Of(session).Where(c => Outermost(c.Caller).FullName == "Vietstar.Database.DatabaseSession")
            .Select(c => c.Callee).ToHashSet(StringComparer.Ordinal);
        Assert.Contains("System.Data.Common.DbTransaction::CommitAsync", calls);
        Assert.Contains("Npgsql.NpgsqlConnection::BeginTransactionAsync", calls);
        Assert.Contains(calls, TransactionControl().IsMatch);
    }
}
