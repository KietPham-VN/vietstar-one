using System.Diagnostics;
using Microsoft.Extensions.Logging;
using Npgsql;
using Vietstar.Database;

namespace Vietstar.Outbox;

/// <summary>How this worker's registry relates to the shared one.</summary>
public enum RegistrationOutcome
{
    /// <summary>No registry existed; this worker's became the shared registry.</summary>
    Registered,

    /// <summary>The shared registry is this worker's.</summary>
    Matched,

    /// <summary>Another registry is in force; this worker claims and acknowledges nothing.</summary>
    Mismatch,
}

public sealed record Registration(RegistrationOutcome Outcome, long Generation);

/// <summary>What one run claimed and how each claimed event ended.</summary>
public sealed record RunStats(long Claimed, long Completed, long Retried, long DeadLettered, long LeaseLost);

/// <summary>Another registry is in force: stop the other workers and adopt one registry.</summary>
public sealed class RegistryMismatchException(long generation)
    : Exception($"the shared outbox registry (generation {generation}) differs from this build's subscribers")
{
    public long Generation { get; } = generation;
}

/// <summary>
/// The outbox delivery engine, a port of the legacy worker. Each aggregate has at most one eligible event
/// across all worker instances; each subscriber's effects commit with its inbox receipt under the lease fence;
/// failures retry with jittered capped exponential backoff and dead-letter after the attempt budget.
/// </summary>
public sealed partial class OutboxWorker
{
    /// <summary>How long a worker with a mismatched registry waits before checking again.</summary>
    private static readonly TimeSpan RegistryRetry = TimeSpan.FromSeconds(30);

    /// <summary>One activity per delivery to one consumer: the parent of its SQL and of its calls to Keycloak.</summary>
    private static readonly ActivitySource Deliveries = new("Vietstar.Outbox");

    private readonly NpgsqlDataSource _source;
    private readonly IOutboxConsumer[] _consumers;
    private readonly Routes _routes;
    private readonly OutboxWorkerOptions _options;
    private readonly ILogger _logger;
    private volatile bool _registered;
    private long _registryCheckedAt;

    public OutboxWorker(NpgsqlDataSource source, IEnumerable<IOutboxConsumer> consumers, OutboxWorkerOptions options, ILogger<OutboxWorker> logger)
    {
        ArgumentNullException.ThrowIfNull(options);
        options.Validate();
        _source = source;
        _consumers = [.. consumers];
        _routes = Routes.From(_consumers.Select(c => c.Subscription));
        _options = options;
        _logger = logger;
    }

    public Guid Id { get; } = Guid.CreateVersion7();

    /// <summary>This build's registry, sorted as the shared registry stores it.</summary>
    public Registry Registry => _routes.Registry;

    /// <summary>Compares this worker's subscriptions with the shared registry, creating it when none exists. Never replaces another.</summary>
    public async Task<Registration> RegisterAsync(CancellationToken cancellationToken)
    {
        if (_consumers.Length == 0)
        {
            return new Registration(RegistrationOutcome.Matched, 0);
        }
        var registration = await OutboxOperations.RegisterAsync(_source, _routes.Registry, cancellationToken).ConfigureAwait(false);
        _registered = registration.Outcome != RegistrationOutcome.Mismatch;
        Volatile.Write(ref _registryCheckedAt, Stopwatch.GetTimestamp());
        return registration;
    }

    /// <summary>Operator action: makes this worker's registry the shared one, audited.</summary>
    public async Task<long> AdoptRegistryAsync(CancellationToken cancellationToken)
    {
        var generation = await OutboxOperations.AdoptAsync(_source, _routes.Registry, cancellationToken).ConfigureAwait(false);
        _registered = true;
        Volatile.Write(ref _registryCheckedAt, Stopwatch.GetTimestamp());
        return generation;
    }

    /// <summary>Claims only as many events as can start immediately and delivers them.</summary>
    public async Task<RunStats> RunOnceAsync(CancellationToken cancellationToken)
    {
        if (_consumers.Length == 0)
        {
            return new RunStats(0, 0, 0, 0, 0);
        }
        if (!_registered)
        {
            var registration = await RegisterAsync(cancellationToken).ConfigureAwait(false);
            if (registration.Outcome == RegistrationOutcome.Mismatch)
            {
                throw new RegistryMismatchException(registration.Generation);
            }
        }
        long limit = Math.Min(_options.BatchSize, _options.MaxConcurrency);
        var (reconciledCompleted, reconciledDead) = await OutboxStore.ReapExhaustedAsync(_source, _routes, limit, _options.MaxAttempts, cancellationToken).ConfigureAwait(false);
        if (reconciledDead > 0)
        {
            LogExhausted(Id, reconciledDead);
        }
        // Taken before the claim, so it never outlives the lease the database grants.
        var leaseDeadline = DateTime.UtcNow + _options.LeaseDuration;
        var claims = await OutboxStore.ClaimAsync(_source, _routes, Id, limit, _options.MaxAttempts, (long)_options.LeaseDuration.TotalMilliseconds, cancellationToken).ConfigureAwait(false);
        if (claims.Count == 0 && Stopwatch.GetElapsedTime(Volatile.Read(ref _registryCheckedAt)) >= _options.RegistryCheckInterval)
        {
            // Idle and the last comparison is old: confirm the shared registry again next run, so a superseded
            // worker reports it. Not on every idle poll: the comparison is two statements, and a superseded
            // worker cannot move an event in the meantime (every statement carries the registry fence).
            _registered = false;
        }
        // Deliveries are not cancelled by shutdown: the active batch drains within its lease.
        var outcomes = await Task.WhenAll(claims.Select(c => ProcessAsync(c, leaseDeadline))).ConfigureAwait(false);
        var stats = new RunStats(
            claims.Count,
            reconciledCompleted + outcomes.Count(o => o == Outcome.Completed),
            outcomes.Count(o => o == Outcome.Retried),
            reconciledDead + outcomes.Count(o => o == Outcome.Dead),
            outcomes.Count(o => o == Outcome.LeaseLost));
        if (stats.Claimed > 0 || stats.DeadLettered > 0 || stats.Completed > 0)
        {
            LogBatch(Id, stats.Claimed, stats.Completed, stats.Retried, stats.DeadLettered, stats.LeaseLost);
        }
        return stats;
    }

    /// <summary>Polls without spinning. On shutdown stops claiming and drains the active batch.</summary>
    public async Task RunAsync(CancellationToken stoppingToken)
    {
        if (_consumers.Length == 0)
        {
            LogIdle();
            try
            {
                await Task.Delay(Timeout.Infinite, stoppingToken).ConfigureAwait(false);
            }
            catch (OperationCanceledException)
            {
                // Shutdown was requested: stop quietly.
            }
            return;
        }
        long full = Math.Min(_options.BatchSize, _options.MaxConcurrency);
        var delay = TimeSpan.Zero;
        while (!stoppingToken.IsCancellationRequested)
        {
            try
            {
                await Task.Delay(delay, stoppingToken).ConfigureAwait(false);
            }
            catch (OperationCanceledException)
            {
                break;
            }
            try
            {
                var stats = await RunOnceAsync(CancellationToken.None).ConfigureAwait(false);
                // A full batch suggests more due work: claim again at once.
                delay = stats.Claimed >= full ? TimeSpan.Zero : _options.PollInterval;
            }
            catch (RegistryMismatchException mismatch)
            {
                LogMismatch(Id, mismatch.Generation);
                delay = RegistryRetry > _options.PollInterval ? RegistryRetry : _options.PollInterval;
            }
            catch (Exception error) when (DatabaseErrors.IsDatabaseFailure(error))
            {
                LogDatabaseFailure(Id, DatabaseErrors.Postgres(error)?.SqlState);
                delay = _options.PollInterval;
            }
        }
    }

    private async Task<Outcome> ProcessAsync(Claim claim, DateTime leaseDeadline)
    {
        var e = claim.Event;
        using var scope = _logger.BeginScope(new Dictionary<string, object?>
        {
            ["event_id"] = e.EventId,
            ["aggregate_id"] = e.AggregateId,
            ["aggregate_version"] = e.AggregateVersion,
            ["correlation_id"] = e.CorrelationId,
            ["causation_id"] = e.CausationId,
            ["attempt"] = e.AttemptCount,
        });
        string? failure = null;
        for (var index = 0; index < _consumers.Length; index++)
        {
            if (!Subscribes(index, e))
            {
                continue;
            }
            var code = await DeliverToAsync(index, claim, leaseDeadline).ConfigureAwait(false);
            if (code == LeaseLostCode)
            {
                return Outcome.LeaseLost;
            }
            if (code is not null && failure != "handler_permanent")
            {
                failure = code;
            }
        }
        var entropy = (ulong)(Low64(claim.LeaseToken) ^ Low64(e.EventId));
        var (state, outcome, delay) = Decide(failure, e.AttemptCount, _options, entropy);
        if (!await OutboxStore.FinishAsync(_source, claim, _routes, state, failure, delay, CancellationToken.None).ConfigureAwait(false))
        {
            return Outcome.LeaseLost;
        }
        if (outcome == Outcome.Dead)
        {
            LogDead(failure);
        }
        else if (outcome == Outcome.Retried)
        {
            LogRetry(delay, failure);
        }
        return outcome;
    }

    /// <summary>Never stored: <see cref="DeliverToAsync"/> returns it when the claim's lease was lost.</summary>
    private const string LeaseLostCode = "lease_lost";

    private bool Subscribes(int index, ClaimedEvent e) =>
        string.Equals(_routes.EventTypes[index], e.EventType, StringComparison.Ordinal) && _routes.SchemaVersions[index] == e.SchemaVersion;

    /// <summary>Delivers to one consumer: null when committed, <see cref="LeaseLostCode"/>, or the failure code it logged.</summary>
    private async Task<string?> DeliverToAsync(int index, Claim claim, DateTime leaseDeadline)
    {
        var identity = _routes.Consumers[index];
        string code;
        string? sqlState = null;
        using var activity = Deliveries.StartActivity("outbox deliver");
        activity?.SetTag("vietstar.outbox.consumer", identity);
        activity?.SetTag("vietstar.outbox.event_type", claim.Event.EventType);
        try
        {
            return await DeliverAsync(_consumers[index], identity, claim, leaseDeadline).ConfigureAwait(false) ? null : LeaseLostCode;
        }
        catch (PermanentConsumerException)
        {
            code = "handler_permanent";
        }
        catch (Exception error) when (DatabaseErrors.IsDatabaseFailure(error))
        {
            code = "database_error";
            sqlState = DatabaseErrors.Postgres(error)?.SqlState;
        }
#pragma warning disable CA1031 // Any other failure of a consumer is classified as retryable, never lost.
        catch (Exception)
        {
            code = "handler_retryable";
        }
#pragma warning restore CA1031
        activity?.SetStatus(ActivityStatusCode.Error, code);
        LogDeliveryFailed(identity, code, sqlState);
        return code;
    }

    /// <summary>True when committed (or already received); false when the lease was lost.</summary>
    private async Task<bool> DeliverAsync(IOutboxConsumer consumer, string identity, Claim claim, DateTime leaseDeadline)
    {
        var remaining = leaseDeadline - DateTime.UtcNow;
        if (remaining <= TimeSpan.Zero)
        {
            return false;
        }
        await using var connection = await _source.OpenConnectionAsync(CancellationToken.None).ConfigureAwait(false);
        await using var transaction = await connection.BeginTransactionAsync(CancellationToken.None).ConfigureAwait(false);
        await OutboxStore.LimitDeliveryAsync(connection, transaction, remaining, CancellationToken.None).ConfigureAwait(false);
        var transactionId = await OutboxStore.BeginDeliveryAsync(connection, transaction, claim, identity, CancellationToken.None).ConfigureAwait(false);
        if (transactionId is not null)
        {
            await HandleAsync(consumer, identity, claim, leaseDeadline, connection, transaction, transactionId).ConfigureAwait(false);
        }
        if (!await OutboxStore.FenceDeliveryAsync(connection, transaction, claim, _routes, CancellationToken.None).ConfigureAwait(false))
        {
            await transaction.RollbackAsync(CancellationToken.None).ConfigureAwait(false);
            return false;
        }
        await transaction.CommitAsync(CancellationToken.None).ConfigureAwait(false);
        return true;
    }

    /// <summary>Runs the consumer inside the delivery transaction; throws the failure to classify.</summary>
    private async Task HandleAsync(
        IOutboxConsumer consumer, string identity, Claim claim, DateTime leaseDeadline,
        NpgsqlConnection connection, NpgsqlTransaction transaction, string transactionId)
    {
        var delivery = new DeliveryTransaction(connection, transaction);
        Exception? handlerError = null;
        var left = leaseDeadline - DateTime.UtcNow;
        // Bound every subscriber by the claim's lease, not a fresh timeout each.
        using (var lease = new CancellationTokenSource(left > TimeSpan.Zero ? left : TimeSpan.FromMilliseconds(1)))
        {
            try
            {
                await consumer.HandleAsync(claim.Event, delivery, lease.Token).ConfigureAwait(false);
            }
#pragma warning disable CA1031 // Kept and rethrown (or wrapped) below, after the commit fence is checked on every outcome.
            catch (Exception error)
            {
                handlerError = error;
            }
#pragma warning restore CA1031
        }
        // Checked on every outcome: effects committed early must never be retried as if they had rolled back.
        var escaped = !await SafeSameTransactionAsync(connection, transaction, transactionId).ConfigureAwait(false);
        if (delivery.Misused || escaped)
        {
            LogMisuse(identity, escaped);
            await SafeRollbackAsync(transaction).ConfigureAwait(false);
            throw new PermanentConsumerException("consumer tried to control its delivery transaction");
        }
        if (handlerError is not null)
        {
            await SafeRollbackAsync(transaction).ConfigureAwait(false);
            if (handlerError is PermanentConsumerException or RetryableConsumerException || DatabaseErrors.IsDatabaseFailure(handlerError))
            {
                throw handlerError;
            }
            throw new RetryableConsumerException("consumer failed", handlerError);
        }
        await OutboxStore.ResetSessionAsync(connection, transaction, CancellationToken.None).ConfigureAwait(false);
    }

    private static async Task<bool> SafeSameTransactionAsync(NpgsqlConnection connection, NpgsqlTransaction transaction, string transactionId)
    {
        try
        {
            return await OutboxStore.SameTransactionAsync(connection, transaction, transactionId, CancellationToken.None).ConfigureAwait(false);
        }
        catch (PostgresException error) when (error.SqlState == PostgresErrorCodes.InFailedSqlTransaction)
        {
            // An aborted transaction is still ours; it can only roll back.
            return true;
        }
        catch (InvalidOperationException)
        {
            // The consumer ended the transaction (or closed the connection) through the NpgsqlTransaction or
            // NpgsqlConnection its command exposes, which the legacy DeliveryTx never did. Effects may have
            // committed outside the fence: dead-letter, never retry as if they had rolled back.
            return false;
        }
    }

    private static async Task SafeRollbackAsync(NpgsqlTransaction transaction)
    {
        try
        {
            await transaction.RollbackAsync(CancellationToken.None).ConfigureAwait(false);
        }
        catch (InvalidOperationException)
        {
            // Already completed.
        }
    }

    internal enum Outcome
    {
        Completed,
        Retried,
        Dead,
        LeaseLost,
    }

    /// <summary>
    /// The state an attempt leaves its event in: completed without failure, dead after a permanent failure or
    /// the last attempt, otherwise pending again after a jittered, capped exponential delay in milliseconds.
    /// </summary>
    internal static (string State, Outcome Outcome, long DelayMs) Decide(string? failure, int attempt, OutboxWorkerOptions options, ulong entropy) =>
        failure switch
        {
            null => ("completed", Outcome.Completed, 0),
            _ when failure == "handler_permanent" || attempt >= options.MaxAttempts => ("dead", Outcome.Dead, 0),
            _ => ("pending", Outcome.Retried, RetryMs(options, attempt, entropy)),
        };

    internal static long RetryMs(OutboxWorkerOptions options, int attempt, ulong entropy)
    {
        var exponent = Math.Clamp(attempt - 1, 0, 62);
        var baseMs = (long)options.RetryBase.TotalMilliseconds;
        var shifted = 1L << exponent;
        var delay = baseMs > long.MaxValue / shifted ? long.MaxValue : baseMs * shifted;
        delay = Math.Min(delay, (long)options.RetryCap.TotalMilliseconds);
        var minimum = Math.Max(delay / 2, 1);
        return minimum + (long)(entropy % (ulong)(delay - minimum + 1));
    }

    private static long Low64(Guid value)
    {
        Span<byte> bytes = stackalloc byte[16];
        value.TryWriteBytes(bytes, bigEndian: true, out _);
        return global::System.Buffers.Binary.BinaryPrimitives.ReadInt64BigEndian(bytes[8..]);
    }

    [LoggerMessage(Level = LogLevel.Warning, Message = "exhausted outbox events dead-lettered (worker {WorkerId}, count {Count})")]
    private partial void LogExhausted(Guid workerId, long count);

    [LoggerMessage(Level = LogLevel.Information, Message = "outbox batch processed (worker {WorkerId}, claimed {Claimed}, completed {Completed}, retried {Retried}, dead {Dead}, lease lost {LeaseLost})")]
    private partial void LogBatch(Guid workerId, long claimed, long completed, long retried, long dead, long leaseLost);

    [LoggerMessage(Level = LogLevel.Information, Message = "no outbox subscriptions registered; worker is idle")]
    private partial void LogIdle();

    [LoggerMessage(Level = LogLevel.Error, Message = "this worker's subscriptions differ from the shared outbox registry (worker {WorkerId}, generation {Generation}); it processes nothing until an operator adopts one registry")]
    private partial void LogMismatch(Guid workerId, long generation);

    [LoggerMessage(Level = LogLevel.Warning, Message = "outbox batch encountered a database failure (worker {WorkerId}, sqlstate {SqlState})")]
    private partial void LogDatabaseFailure(Guid workerId, string? sqlState);

    [LoggerMessage(Level = LogLevel.Warning, Message = "outbox delivery failed (consumer {Consumer}, failure {Failure}, sqlstate {SqlState})")]
    private partial void LogDeliveryFailed(string consumer, string failure, string? sqlState);

    [LoggerMessage(Level = LogLevel.Error, Message = "consumer tried to control its delivery transaction; the event is dead-lettered (consumer {Consumer}, escaped {Escaped})")]
    private partial void LogMisuse(string consumer, bool escaped);

    [LoggerMessage(Level = LogLevel.Warning, Message = "outbox event dead-lettered (failure {Failure})")]
    private partial void LogDead(string? failure);

    [LoggerMessage(Level = LogLevel.Information, Message = "outbox retry scheduled (retry after {RetryAfterMs} ms, failure {Failure})")]
    private partial void LogRetry(long retryAfterMs, string? failure);
}
