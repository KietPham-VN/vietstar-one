using Microsoft.Extensions.Logging;

namespace Vietstar.Worker;

/// <summary>The worker command's own log lines (Program.cs), as source-generated logger messages.</summary>
internal static partial class WorkerLog
{
    [LoggerMessage(Level = LogLevel.Information, Message = "outbox subscriber registry recorded")]
    public static partial void RegistryRecorded(ILogger logger);

    [LoggerMessage(Level = LogLevel.Information, Message = "outbox worker stopped")]
    public static partial void Stopped(ILogger logger);

    [LoggerMessage(Level = LogLevel.Warning, Message = "dead outbox event {EventId} returned to the queue by an operator")]
    public static partial void Replayed(ILogger logger, Guid eventId);

    [LoggerMessage(Level = LogLevel.Warning, Message = "dead outbox event {EventId} skipped by an operator")]
    public static partial void Skipped(ILogger logger, Guid eventId);

    [LoggerMessage(Level = LogLevel.Warning, Message = "outbox subscriber registry adopted by an operator (generation {Generation})")]
    public static partial void RegistryAdopted(ILogger logger, long generation);

    // Only the SQLSTATE is logged: the exception can carry connection details.
    [LoggerMessage(Level = LogLevel.Error, Message = "outbox database check failed (sqlstate {SqlState})")]
    public static partial void DatabaseCheckFailed(ILogger logger, string? sqlState);
}
