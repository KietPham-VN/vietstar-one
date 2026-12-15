using Microsoft.EntityFrameworkCore;

namespace Vietstar.Database.Persistence;

/// <summary>
/// PostgreSQL functions that LINQ queries and <c>ExecuteUpdate</c> calls can use. Only for the runtime contexts:
/// the schema-owning migrations context does not map them, so the schema model is unchanged.
/// </summary>
public static class PostgresFunctions
{
    /// <summary>
    /// <c>clock_timestamp()</c>: the database clock when the expression is evaluated, the clock the Identity tables
    /// are stamped with (not <c>now()</c>, the transaction start, and not the application clock).
    /// </summary>
    public static DateTimeOffset ClockTimestamp() =>
        throw new InvalidOperationException("clock_timestamp() runs in PostgreSQL; use it only inside an EF Core query.");

    /// <summary>Maps the functions; call from a runtime context's <c>OnModelCreating</c>.</summary>
    public static void Register(ModelBuilder modelBuilder)
    {
        ArgumentNullException.ThrowIfNull(modelBuilder);
        modelBuilder.HasDbFunction(typeof(PostgresFunctions).GetMethod(nameof(ClockTimestamp))!)
            .HasName("clock_timestamp")
            .IsBuiltIn();
    }
}
