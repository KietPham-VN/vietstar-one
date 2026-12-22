using System.Data;
using Microsoft.EntityFrameworkCore;
using Npgsql;
using Vietstar.Application;

namespace Vietstar.Database;

/// <summary>What the scope's open transaction is for.</summary>
public enum SessionMode
{
    None,

    /// <summary>A command pipeline transaction (READ COMMITTED, read-write).</summary>
    Command,

    /// <summary>A query snapshot (REPEATABLE READ, READ ONLY).</summary>
    Query,
}

/// <summary>
/// The scope's single PostgreSQL connection and transaction. Only the pipeline behaviors (and infrastructure
/// code in this assembly and the outbox) begin, commit or roll back; handlers get module DbContexts and SQL
/// commands that are already enlisted, and cannot obtain a context outside a pipeline transaction.
/// </summary>
public sealed class DatabaseSession(NpgsqlDataSource dataSource, IEnumerable<IModuleDbContextFactory> factories) : IAsyncDisposable, IDisposable
{
    private readonly Dictionary<Type, IModuleDbContextFactory> _factories = factories.ToDictionary(static f => f.ContextType);
    private readonly Dictionary<Type, DbContext> _contexts = [];
    private NpgsqlConnection? _connection;
    private NpgsqlTransaction? _transaction;
    private bool _completed;
    private PendingEvents? _events;

    public SessionMode Mode { get; private set; }

    /// <summary>The events the current command recorded. Only valid inside a command.</summary>
    public PendingEvents Events =>
        Mode == SessionMode.Command && _events is not null
            ? _events
            : throw new InvalidOperationException("Events can only be recorded inside the command pipeline.");

    /// <summary>The open connection; only for SQL that EF Core cannot express. Use <see cref="Sql"/> to create commands.</summary>
    internal NpgsqlConnection Connection => _connection ?? throw NotInTransaction();

    internal NpgsqlTransaction Transaction => _transaction ?? throw NotInTransaction();

    /// <summary>
    /// A module DbContext sharing this scope's connection and transaction. Throws outside a pipeline
    /// transaction, which makes it impossible for a handler to write without the pipeline.
    /// </summary>
    public TContext Db<TContext>() where TContext : DbContext
    {
        if (Mode == SessionMode.None || _connection is null || _transaction is null)
        {
            throw NotInTransaction();
        }
        if (_contexts.TryGetValue(typeof(TContext), out var existing))
        {
            return (TContext)existing;
        }
        if (!_factories.TryGetValue(typeof(TContext), out var factory))
        {
            throw new InvalidOperationException($"{typeof(TContext).Name} is not registered as a module DbContext.");
        }
        var context = factory.Create(_connection);
        context.Database.UseTransaction(_transaction);
        if (Mode == SessionMode.Query)
        {
            context.ChangeTracker.QueryTrackingBehavior = QueryTrackingBehavior.NoTracking;
        }
        _contexts.Add(typeof(TContext), context);
        return (TContext)context;
    }

    /// <summary>A parameterized SQL command enlisted in the current transaction. Transaction-control statements are refused.</summary>
    public NpgsqlCommand Sql(string sql)
    {
        SqlGuard.EnsureNoTransactionControl(sql);
        var command = Connection.CreateCommand();
        command.Transaction = Transaction;
        command.CommandText = sql;
        return command;
    }

    /// <summary>
    /// Several parameterized statements enlisted in the current transaction and sent in one round trip. PostgreSQL
    /// runs them in the order given, each as its own statement, and stops at the first that fails. Every statement
    /// is held to the rule of <see cref="Sql"/>; parameters go on <c>BatchCommands[i]</c>.
    /// </summary>
    public NpgsqlBatch Batch(IReadOnlyList<string> statements)
    {
        ArgumentNullException.ThrowIfNull(statements);
        ArgumentOutOfRangeException.ThrowIfZero(statements.Count);
        var batch = new NpgsqlBatch(Connection, Transaction);
        foreach (var sql in statements)
        {
            SqlGuard.EnsureNoTransactionControl(sql);
            batch.BatchCommands.Add(new NpgsqlBatchCommand(sql));
        }
        return batch;
    }

    internal async Task BeginAsync(SessionMode mode, CancellationToken cancellationToken)
    {
        if (Mode != SessionMode.None)
        {
            throw new InvalidOperationException(
                $"A {Mode} transaction is already open in this scope; commands and queries cannot be nested.");
        }
        _connection = await dataSource.OpenConnectionAsync(cancellationToken).ConfigureAwait(false);
        try
        {
            _transaction = mode == SessionMode.Query
                ? await _connection.BeginTransactionAsync(IsolationLevel.RepeatableRead, cancellationToken).ConfigureAwait(false)
                : await _connection.BeginTransactionAsync(IsolationLevel.ReadCommitted, cancellationToken).ConfigureAwait(false);
            if (mode == SessionMode.Query)
            {
                await using var readOnly = new NpgsqlCommand("SET TRANSACTION READ ONLY", _connection, _transaction);
                await readOnly.ExecuteNonQueryAsync(cancellationToken).ConfigureAwait(false);
            }
        }
        catch
        {
            await EndAsync().ConfigureAwait(false);
            throw;
        }
        Mode = mode;
        _completed = false;
        _events = mode == SessionMode.Command ? new PendingEvents() : null;
    }

    /// <summary>Commits. Never cancellable: a commit that started must finish or fail on its own.</summary>
    internal async Task CommitAsync()
    {
        // Completed whether it succeeds or not: after a failed COMMIT the transaction cannot be rolled back.
        _completed = true;
        await Transaction.CommitAsync(CancellationToken.None).ConfigureAwait(false);
    }

    /// <summary>Rolls back; a rollback that cannot be confirmed leaves the connection to be discarded.</summary>
    internal async Task<bool> TryRollbackAsync()
    {
        if (_transaction is null || _completed)
        {
            return true;
        }
        try
        {
            _completed = true;
            await _transaction.RollbackAsync(CancellationToken.None).ConfigureAwait(false);
            return true;
        }
        catch (Exception error) when (error is NpgsqlException or InvalidOperationException or ObjectDisposedException)
        {
            return false;
        }
    }

    internal async ValueTask EndAsync()
    {
        foreach (var context in _contexts.Values)
        {
            await context.DisposeAsync().ConfigureAwait(false);
        }
        _contexts.Clear();
        if (_transaction is not null)
        {
            await _transaction.DisposeAsync().ConfigureAwait(false);
            _transaction = null;
        }
        if (_connection is not null)
        {
            await _connection.DisposeAsync().ConfigureAwait(false);
            _connection = null;
        }
        _events = null;
        Mode = SessionMode.None;
    }

    public ValueTask DisposeAsync() => EndAsync();

    /// <summary>Synchronous disposal for scopes disposed synchronously; releases the same resources.</summary>
    public void Dispose()
    {
        foreach (var context in _contexts.Values)
        {
            context.Dispose();
        }
        _contexts.Clear();
        _transaction?.Dispose();
        _transaction = null;
        _connection?.Dispose();
        _connection = null;
        _events = null;
        Mode = SessionMode.None;
    }

    private static InvalidOperationException NotInTransaction() =>
        new("No pipeline transaction is open: send a command or query through Mediator instead of calling persistence directly.");
}

/// <summary>Refuses SQL that would end or change the pipeline-owned transaction.</summary>
public static class SqlGuard
{
    private static readonly string[] Forbidden =
        ["BEGIN", "COMMIT", "ROLLBACK", "END", "ABORT", "SAVEPOINT", "RELEASE", "START", "PREPARE", "SET", "RESET", "DISCARD", "COPY", "LISTEN", "UNLISTEN", "NOTIFY"];

    public static void EnsureNoTransactionControl(string sql)
    {
        ArgumentNullException.ThrowIfNull(sql);
        var span = sql.AsSpan().TrimStart();
        var end = 0;
        while (end < span.Length && char.IsAsciiLetter(span[end]))
        {
            end++;
        }
        var keyword = span[..end].ToString();
        if (Forbidden.Contains(keyword, StringComparer.OrdinalIgnoreCase) || sql.Contains(';', StringComparison.Ordinal))
        {
            throw new InvalidOperationException("Transaction-control or multi-statement SQL is not allowed inside the pipeline.");
        }
    }
}
