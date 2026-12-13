namespace Vietstar.Outbox.Tests;

/// <summary>Ports of the legacy outbox unit tests (delivery.rs, worker.rs).</summary>
public sealed class EngineUnitTests
{
    [Theory]
    [InlineData("SELECT 1")]
    [InlineData("  insert into t values ($1)")]
    [InlineData("UPDATE t SET a = 1")]
    [InlineData("DELETE FROM t")]
    [InlineData("WITH x AS (SELECT 1) SELECT * FROM x")]
    [InlineData("(SELECT 1)")]
    [InlineData("-- note\nSELECT 1")]
    [InlineData("/* outer /* inner */ */ SELECT 1")]
    [InlineData("SELECT set_config('x.y', '1', true)")]
    [InlineData("LOCK TABLE t IN SHARE MODE")]
    [InlineData("CALL p()")]
    public void data_statements_are_allowed(string sql) => Assert.True(DeliveryTransaction.Allowed(sql), sql);

    [Theory]
    [InlineData("COMMIT")]
    [InlineData("commit")]
    [InlineData(" ; COMMIT")]
    [InlineData("END")]
    [InlineData("ROLLBACK")]
    [InlineData("ABORT")]
    [InlineData("BEGIN")]
    [InlineData("START TRANSACTION")]
    [InlineData("SAVEPOINT s")]
    [InlineData("RELEASE SAVEPOINT s")]
    [InlineData("PREPARE TRANSACTION 'x'")]
    [InlineData("SET search_path = evil")]
    [InlineData("set local statement_timeout = 0")]
    [InlineData("RESET ALL")]
    [InlineData("DISCARD ALL")]
    [InlineData("LISTEN channel")]
    [InlineData("COPY t FROM STDIN")]
    [InlineData("-- hidden\nCOMMIT")]
    [InlineData("/* hidden */ COMMIT")]
    [InlineData("/* unterminated COMMIT")]
    [InlineData("")]
    [InlineData("   ")]
    [InlineData("-- only a comment")]
    [InlineData("SELECT 1; COMMIT")]
    public void transaction_and_session_control_are_refused(string sql) => Assert.False(DeliveryTransaction.Allowed(sql), sql);

    [Fact]
    public void retry_delays_grow_with_jitter_and_cap()
    {
        var options = new OutboxWorkerOptions { RetryBase = TimeSpan.FromMilliseconds(20), RetryCap = TimeSpan.FromMilliseconds(120) };
        Assert.Equal(10, OutboxWorker.RetryMs(options, 1, 0));
        Assert.Equal(20, OutboxWorker.RetryMs(options, 1, 10));
        Assert.Equal(80, OutboxWorker.RetryMs(options, 3, 40));
        Assert.Equal(120, OutboxWorker.RetryMs(options, int.MaxValue, 60));
    }

    [Fact]
    public void attempts_complete_retry_or_die()
    {
        var options = new OutboxWorkerOptions { MaxAttempts = 3, RetryBase = TimeSpan.FromMilliseconds(20), RetryCap = TimeSpan.FromMilliseconds(120) };
        Assert.Equal(("completed", OutboxWorker.Outcome.Completed, 0L), OutboxWorker.Decide(null, 3, options, 0));
        Assert.Equal(("pending", OutboxWorker.Outcome.Retried, 20L), OutboxWorker.Decide("handler_retryable", 1, options, 10));
        Assert.Equal(("pending", OutboxWorker.Outcome.Retried, 20L), OutboxWorker.Decide("database_error", 2, options, 0));
        Assert.Equal(("dead", OutboxWorker.Outcome.Dead, 0L), OutboxWorker.Decide("handler_retryable", 3, options, 0));
        Assert.Equal(("dead", OutboxWorker.Outcome.Dead, 0L), OutboxWorker.Decide("handler_permanent", 1, options, 0));
    }

    [Fact]
    public void configurations_and_subscriptions_are_validated()
    {
        new OutboxWorkerOptions().Validate();
        OutboxWorkerOptions[] limits =
        [
            new() { BatchSize = 0 },
            new() { MaxConcurrency = 65 },
            new() { MaxAttempts = 0 },
        ];
        foreach (var broken in limits)
        {
            var error = Assert.Throws<InvalidOperationException>(broken.Validate);
            Assert.StartsWith("batch size", error.Message, StringComparison.Ordinal);
        }
        OutboxWorkerOptions[] intervals =
        [
            new() { PollInterval = TimeSpan.Zero },
            new() { LeaseDuration = TimeSpan.FromDays(32) },
            new() { RetryBase = TimeSpan.FromSeconds(10), RetryCap = TimeSpan.FromSeconds(1) },
        ];
        foreach (var broken in intervals)
        {
            var error = Assert.Throws<InvalidOperationException>(broken.Validate);
            Assert.StartsWith("intervals", error.Message, StringComparison.Ordinal);
        }
        static OutboxSubscription At(string consumer, string eventType, int version) => new(consumer, eventType, version);
        var routes = Routes.From([At("b", "catalog.product.published", 1), At("a", "catalog.product.published", 1)]);
        Assert.Equal(["b", "a"], routes.Consumers);
        Assert.Equal(["a", "b"], routes.Registry.Consumers);
        foreach (var invalid in new[] { At("", "x", 1), At(" a", "x", 1), At("a", "x", 0), At("a", "x", 65536) })
        {
            var error = Assert.Throws<InvalidOperationException>(() => Routes.From([invalid]));
            Assert.StartsWith("subscription names", error.Message, StringComparison.Ordinal);
        }
        var duplicate = Assert.Throws<InvalidOperationException>(() => Routes.From([At("a", "x", 1), At("a", "x", 1)]));
        Assert.StartsWith("duplicate", duplicate.Message, StringComparison.Ordinal);
    }

    [Fact]
    public void Consumers_never_receive_the_command_connection_or_transaction()
    {
        Type[] forbidden = [typeof(System.Data.Common.DbCommand), typeof(System.Data.Common.DbConnection), typeof(System.Data.Common.DbTransaction)];
        var exposed = typeof(DeliveryTransaction).GetMembers(System.Reflection.BindingFlags.Public | System.Reflection.BindingFlags.Instance | System.Reflection.BindingFlags.Static)
            .SelectMany(m => m switch
            {
                System.Reflection.MethodInfo method => method.GetParameters().Select(p => p.ParameterType).Append(method.ReturnType),
                System.Reflection.PropertyInfo property => [property.PropertyType],
                System.Reflection.FieldInfo field => [field.FieldType],
                _ => [],
            })
            .SelectMany(t => t.IsGenericType ? t.GetGenericArguments().Append(t) : [t])
            .Where(t => forbidden.Any(f => f.IsAssignableFrom(t)))
            .ToArray();
        Assert.Empty(exposed);
    }
}
