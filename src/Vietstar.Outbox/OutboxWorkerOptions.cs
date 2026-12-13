namespace Vietstar.Outbox;

/// <summary>Worker limits. Defaults and validation follow the legacy <c>WorkerConfig</c>.</summary>
public sealed record OutboxWorkerOptions
{
    public int BatchSize { get; init; } = 4;
    public int MaxConcurrency { get; init; } = 4;
    public TimeSpan PollInterval { get; init; } = TimeSpan.FromSeconds(1);
    public TimeSpan LeaseDuration { get; init; } = TimeSpan.FromSeconds(30);
    public int MaxAttempts { get; init; } = 8;
    public TimeSpan RetryBase { get; init; } = TimeSpan.FromSeconds(1);
    public TimeSpan RetryCap { get; init; } = TimeSpan.FromSeconds(300);

    /// <summary>Positive limits, concurrency in 1..64, intervals in 1 ms..31 days, retry base not above the cap.</summary>
    public void Validate()
    {
        if (BatchSize < 1 || MaxConcurrency is < 1 or > 64 || MaxAttempts < 1)
        {
            throw new InvalidOperationException("batch size and maximum attempts must be positive, with concurrency in 1..=64");
        }
        var max = TimeSpan.FromDays(31);
        TimeSpan[] intervals = [PollInterval, LeaseDuration, RetryBase, RetryCap];
        if (intervals.Any(i => i < TimeSpan.FromMilliseconds(1) || i > max) || RetryBase > RetryCap)
        {
            throw new InvalidOperationException("intervals must be in 1 ms..=31 days and the retry base must not exceed the cap");
        }
    }
}
