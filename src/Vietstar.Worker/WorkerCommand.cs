namespace Vietstar.Worker;

internal enum WorkerMode
{
    Run,
    Status,
    DeadLetters,
    Replay,
    Skip,
    AdoptRegistry,
}

/// <summary>The worker's command line, parsed exactly like the legacy binary.</summary>
internal sealed record WorkerCommand(WorkerMode Mode, Guid EventId = default, string Reason = "")
{
    public const string Usage = """
        usage: vietstar-worker [--status | --dead-letters
            | --replay <event-id> --reason <text> --confirm
            | --skip <event-id> --reason <text> --confirm
            | --adopt-registry --confirm]
        """;

    /// <summary>Parses the arguments or throws <see cref="ArgumentException"/> with an operator-facing message.</summary>
    public static WorkerCommand Parse(IReadOnlyList<string> args) => args switch
    {
        [] => new(WorkerMode.Run),
        ["--status"] => new(WorkerMode.Status),
        ["--dead-letters"] => new(WorkerMode.DeadLetters),
        ["--replay", var id, "--reason", var reason, "--confirm"] => new(WorkerMode.Replay, ParseEventId(id), reason),
        ["--skip", var id, "--reason", var reason, "--confirm"] => new(WorkerMode.Skip, ParseEventId(id), reason),
        ["--adopt-registry", "--confirm"] => new(WorkerMode.AdoptRegistry),
        ["--replay" or "--skip", ..] or ["--adopt-registry"] => throw new ArgumentException(
            "this changes the outbox; give --reason <text> where required and repeat the command with --confirm"),
        _ => throw new ArgumentException(Usage),
    };

    private static Guid ParseEventId(string value) =>
        Guid.TryParseExact(value, "D", out var id) ? id : throw new ArgumentException("invalid event ID");
}
