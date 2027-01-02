namespace Vietstar.WorkflowTrial;

/// <summary>Every duration of the trial, in one place: the engine's configuration and the trial's own loops use the same values.</summary>
/// <param name="JobLock">How long a worker holds an external job.</param>
/// <param name="LockReset">How often the engine releases expired locks.</param>
/// <param name="InternalJobLock">How long the engine's own executor holds a job or a timer, so how long a killed engine keeps it.</param>
/// <param name="SweepEvery">Interval of the sweep.</param>
/// <param name="SettledAfter">Age at which a change that has not reached the engine is swept.</param>
/// <param name="EndedGrace">How long an ended workflow may still have an instance.</param>
/// <param name="StuckAfter">Age at which open work counts as stuck.</param>
/// <param name="HttpTimeout">Limit of one request to the engine.</param>
/// <param name="DeliveryBudget">Limit of all requests of one delivery.</param>
public sealed record TrialTimings(
    TimeSpan JobLock,
    TimeSpan LockReset,
    TimeSpan InternalJobLock,
    TimeSpan SweepEvery,
    TimeSpan SettledAfter,
    TimeSpan EndedGrace,
    TimeSpan StuckAfter,
    TimeSpan HttpTimeout,
    TimeSpan DeliveryBudget)
{
    public static TrialTimings Default { get; } = new(
        TimeSpan.FromSeconds(20),
        TimeSpan.FromSeconds(5),
        TimeSpan.FromSeconds(30),
        TimeSpan.FromSeconds(30),
        TimeSpan.FromSeconds(30),
        TimeSpan.FromMinutes(2),
        TimeSpan.FromMinutes(5),
        TimeSpan.FromSeconds(3),
        TimeSpan.FromSeconds(20));

    /// <summary>Shorter waits for the checks.</summary>
    public static TrialTimings Checks { get; } = new(
        TimeSpan.FromSeconds(5),
        TimeSpan.FromSeconds(1),
        TimeSpan.FromSeconds(5),
        TimeSpan.FromSeconds(5),
        TimeSpan.FromSeconds(5),
        TimeSpan.FromSeconds(15),
        TimeSpan.FromMinutes(1),
        TimeSpan.FromSeconds(3),
        TimeSpan.FromSeconds(20));
}
