namespace Vietstar.Outbox;

/// <summary>
/// A bounded maintenance pass the worker runs on its cleanup interval (for example removing expired identity
/// sessions). Implementations delete in bounded batches and never throw for ordinary database failures they can
/// retry next interval; the worker logs and continues on any exception.
/// </summary>
public interface IHousekeepingTask
{
    /// <summary>A short stable label for logs.</summary>
    string Name { get; }

    /// <summary>Runs one pass and returns how many rows it removed.</summary>
    Task<long> RunAsync(CancellationToken cancellationToken);
}
