using System.Data.Common;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Microsoft.Extensions.DependencyInjection;
using Npgsql;

namespace Vietstar.Database;

/// <summary>Creates a module's DbContext on the scope's connection.</summary>
public interface IModuleDbContextFactory
{
    Type ContextType { get; }

    DbContext Create(NpgsqlConnection connection);
}

internal sealed class ModuleDbContextFactory<TContext>(IServiceProvider services, Action<DbContextOptionsBuilder>? configure)
    : IModuleDbContextFactory where TContext : DbContext
{
    public Type ContextType => typeof(TContext);

    public DbContext Create(NpgsqlConnection connection)
    {
        var builder = new DbContextOptionsBuilder<TContext>()
            .UseNpgsql(connection, static npgsql => npgsql.CommandTimeout(30))
            .AddInterceptors(TransactionGuardInterceptor.Instance, SqlGuardInterceptor.Instance)
            .EnableThreadSafetyChecks();
        configure?.Invoke(builder);
        return ActivatorUtilities.CreateInstance<TContext>(services, builder.Options);
    }
}

public static class ModuleDbContextRegistration
{
    /// <summary>
    /// Registers a module DbContext. It is only reachable through <see cref="DatabaseSession.Db{TContext}"/>,
    /// which enlists it in the pipeline-owned transaction.
    /// </summary>
    public static IServiceCollection AddModuleDbContext<TContext>(
        this IServiceCollection services, Action<DbContextOptionsBuilder>? configure = null) where TContext : DbContext
    {
        services.AddSingleton<IModuleDbContextFactory>(sp => new ModuleDbContextFactory<TContext>(sp, configure));
        return services;
    }
}

/// <summary>EF Core may not begin, commit or roll back: the pipeline owns the transaction.</summary>
internal sealed class TransactionGuardInterceptor : DbTransactionInterceptor
{
    public static readonly TransactionGuardInterceptor Instance = new();

    public override InterceptionResult<DbTransaction> TransactionStarting(
        DbConnection connection, TransactionStartingEventData eventData, InterceptionResult<DbTransaction> result) => throw Refused();

    public override ValueTask<InterceptionResult<DbTransaction>> TransactionStartingAsync(
        DbConnection connection, TransactionStartingEventData eventData, InterceptionResult<DbTransaction> result,
        CancellationToken cancellationToken = default) => throw Refused();

    public override InterceptionResult TransactionCommitting(
        DbTransaction transaction, TransactionEventData eventData, InterceptionResult result) => throw Refused();

    public override ValueTask<InterceptionResult> TransactionCommittingAsync(
        DbTransaction transaction, TransactionEventData eventData, InterceptionResult result,
        CancellationToken cancellationToken = default) => throw Refused();

    public override InterceptionResult TransactionRollingBack(
        DbTransaction transaction, TransactionEventData eventData, InterceptionResult result) => throw Refused();

    public override ValueTask<InterceptionResult> TransactionRollingBackAsync(
        DbTransaction transaction, TransactionEventData eventData, InterceptionResult result,
        CancellationToken cancellationToken = default) => throw Refused();

    private static InvalidOperationException Refused() =>
        new("Handlers cannot control the transaction; the command pipeline owns begin, commit and rollback.");
}

/// <summary>Refuses raw transaction-control SQL sent through EF Core.</summary>
internal sealed class SqlGuardInterceptor : DbCommandInterceptor
{
    public static readonly SqlGuardInterceptor Instance = new();

    public override InterceptionResult<DbDataReader> ReaderExecuting(DbCommand command, CommandEventData eventData, InterceptionResult<DbDataReader> result)
    {
        Check(command, eventData);
        return result;
    }

    public override ValueTask<InterceptionResult<DbDataReader>> ReaderExecutingAsync(
        DbCommand command, CommandEventData eventData, InterceptionResult<DbDataReader> result, CancellationToken cancellationToken = default)
    {
        Check(command, eventData);
        return ValueTask.FromResult(result);
    }

    public override InterceptionResult<int> NonQueryExecuting(DbCommand command, CommandEventData eventData, InterceptionResult<int> result)
    {
        Check(command, eventData);
        return result;
    }

    public override ValueTask<InterceptionResult<int>> NonQueryExecutingAsync(
        DbCommand command, CommandEventData eventData, InterceptionResult<int> result, CancellationToken cancellationToken = default)
    {
        Check(command, eventData);
        return ValueTask.FromResult(result);
    }

    public override InterceptionResult<object> ScalarExecuting(DbCommand command, CommandEventData eventData, InterceptionResult<object> result)
    {
        Check(command, eventData);
        return result;
    }

    public override ValueTask<InterceptionResult<object>> ScalarExecutingAsync(
        DbCommand command, CommandEventData eventData, InterceptionResult<object> result, CancellationToken cancellationToken = default)
    {
        Check(command, eventData);
        return ValueTask.FromResult(result);
    }

    // EF Core batches its own generated statements with ';' and issues SAVEPOINTs; only raw SQL is checked.
    private static void Check(DbCommand command, CommandEventData eventData)
    {
        if (eventData.CommandSource is CommandSource.FromSqlQuery or CommandSource.ExecuteSqlRaw)
        {
            SqlGuard.EnsureNoTransactionControl(command.CommandText);
        }
    }
}
