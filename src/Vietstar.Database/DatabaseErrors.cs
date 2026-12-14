using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;
using Npgsql;
using Vietstar.SharedKernel;

namespace Vietstar.Database;

/// <summary>Maps database failures to public categories, like the legacy <c>classify</c>.</summary>
public static partial class DatabaseErrors
{
    public const string UniqueViolation = "23505";

    /// <summary>The SQLSTATE of a PostgreSQL error, unwrapping EF Core exceptions.</summary>
    public static PostgresException? Postgres(Exception error) => error switch
    {
        PostgresException postgres => postgres,
        DbUpdateException { InnerException: PostgresException postgres } => postgres,
        _ when error.InnerException is not null => Postgres(error.InnerException),
        _ => null,
    };

    public static bool IsUniqueViolation(Exception error, string? constraint = null) =>
        Postgres(error) is { SqlState: UniqueViolation } postgres
        && (constraint is null || string.Equals(postgres.ConstraintName, constraint, StringComparison.Ordinal));

    /// <summary>
    /// Serialization failures and deadlocks are a retryable concurrency conflict; every other database failure
    /// is "infrastructure unavailable". Business conflicts are mapped by the module that knows the constraint.
    /// </summary>
    public static VietstarException Classify(Exception error, ILogger logger)
    {
        var postgres = Postgres(error);
        if (postgres is { SqlState: "40001" or "40P01" })
        {
            return new VietstarException(ErrorCode.ConcurrencyConflict, "concurrent modification", error);
        }
        LogFailure(logger, postgres?.SqlState, postgres?.ConstraintName, error.GetType().Name);
        return new VietstarException(ErrorCode.Infrastructure, "database operation failed", error);
    }

    public static bool IsDatabaseFailure(Exception error) =>
        error is NpgsqlException or DbUpdateException or TimeoutException || Postgres(error) is not null;

    [LoggerMessage(Level = LogLevel.Warning, Message = "database operation failed (sqlstate {SqlState}, constraint {Constraint}, {ErrorType})")]
    private static partial void LogFailure(ILogger logger, string? sqlState, string? constraint, string errorType);
}
