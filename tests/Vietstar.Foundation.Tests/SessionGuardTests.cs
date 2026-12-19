using Microsoft.Extensions.DependencyInjection;
using Vietstar.Database;

namespace Vietstar.Foundation.Tests;

public sealed class SessionGuardTests
{
    [Fact]
    public void Db_outside_a_pipeline_transaction_throws()
    {
        var services = new ServiceCollection();
        services.AddVietstarDatabase(new DatabaseOptions { Url = "postgres://u:p@127.0.0.1:1/none" });
        services.AddModuleDbContext<TestDbContext>();
        using var provider = services.BuildServiceProvider();
        using var scope = provider.CreateScope();
        var session = scope.ServiceProvider.GetRequiredService<DatabaseSession>();

        Assert.Throws<InvalidOperationException>(() => session.Db<TestDbContext>());
        Assert.Throws<InvalidOperationException>(() => session.Sql("SELECT 1"));
    }

    [Theory]
    [InlineData("COMMIT")]
    [InlineData("  rollback")]
    [InlineData("BEGIN")]
    [InlineData("SAVEPOINT a")]
    [InlineData("SET TRANSACTION ISOLATION LEVEL SERIALIZABLE")]
    [InlineData("SELECT 1; COMMIT")]
    [InlineData("end")]
    public void Transaction_control_sql_is_rejected(string sql) =>
        Assert.Throws<InvalidOperationException>(() => SqlGuard.EnsureNoTransactionControl(sql));

    [Theory]
    [InlineData("SELECT 1")]
    [InlineData("INSERT INTO t VALUES ($1)")]
    [InlineData("WITH x AS (SELECT 1) SELECT * FROM x")]
    public void Ordinary_sql_is_allowed(string sql) => Assert.Null(Record.Exception(() => SqlGuard.EnsureNoTransactionControl(sql)));
}
