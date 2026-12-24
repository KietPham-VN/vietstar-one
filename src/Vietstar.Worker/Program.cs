using System.Globalization;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;
using Npgsql;
using Vietstar.Database;
using Vietstar.Hosting;
using Vietstar.Outbox;
using Vietstar.Worker;
using Vietstar.Worker.Composition;

WorkerCommand command;
WorkerSettings settings;
try
{
    command = WorkerCommand.Parse(args);
    settings = WorkerSettings.FromEnvironment();
}
catch (Exception error) when (error is ArgumentException or InvalidOperationException)
{
    await Console.Error.WriteLineAsync(error.Message).ConfigureAwait(false);
    return 2;
}

var builder = Host.CreateApplicationBuilder(new HostApplicationBuilderSettings { Args = [], DisableDefaults = false });
builder.Logging.AddVietstarConsole();
builder.Services.AddSingleton(settings);
builder.Services.AddSingleton(settings.Outbox);
builder.Services.AddSingleton(_ => NpgsqlDataSource.Create(
    command.Mode == WorkerMode.Run ? settings.Database.ConnectionString() : (settings.Database with { MaxPoolSize = 1 }).ConnectionString()));
builder.Services.AddSingleton<OutboxWorker>();
builder.Services.AddModules(settings);
if (command.Mode == WorkerMode.Run)
{
    builder.Services.AddHostedService<OutboxDeliveryService>();
    builder.Services.AddHostedService<CleanupService>();
    builder.Services.AddWorkerTelemetry();
    // Draining the active batch is bounded by the lease; give shutdown that long.
    builder.Services.Configure<HostOptions>(o => o.ShutdownTimeout = settings.Outbox.LeaseDuration + TimeSpan.FromSeconds(5));
}

using var host = builder.Build();
var logger = host.Services.GetRequiredService<ILoggerFactory>().CreateLogger("vietstar.worker");
var source = host.Services.GetRequiredService<NpgsqlDataSource>();
var worker = host.Services.GetRequiredService<OutboxWorker>();
#pragma warning disable CA1848 // One log line per operator command: LoggerMessage delegates save nothing here.
try
{
    switch (command.Mode)
    {
        case WorkerMode.Run:
            var registration = await worker.RegisterAsync(CancellationToken.None).ConfigureAwait(false);
            if (registration.Outcome == RegistrationOutcome.Mismatch)
            {
                await Console.Error.WriteLineAsync(string.Create(CultureInfo.InvariantCulture,
                    $"the shared outbox registry (generation {registration.Generation}) differs from this build's subscribers; stop the other workers and run --adopt-registry --confirm")).ConfigureAwait(false);
                return 1;
            }
            if (registration.Outcome == RegistrationOutcome.Registered)
            {
                logger.LogInformation("outbox subscriber registry recorded");
            }
            await host.RunAsync().ConfigureAwait(false);
            logger.LogInformation("outbox worker stopped");
            return 0;
        case WorkerMode.Status:
            var counts = await OutboxOperations.StatusAsync(source, CancellationToken.None).ConfigureAwait(false);
            Console.WriteLine(string.Create(CultureInfo.InvariantCulture,
                $"pending={counts.Pending} processing={counts.Processing} completed={counts.Completed} dead={counts.Dead} skipped={counts.Skipped}"));
            return 0;
        case WorkerMode.DeadLetters:
            var dead = await OutboxOperations.DeadLettersAsync(source, OutboxOperations.MaxDeadLetterPage, CancellationToken.None).ConfigureAwait(false);
            foreach (var e in dead)
            {
                Console.WriteLine(string.Create(CultureInfo.InvariantCulture,
                    $"{e.EventId} {e.AggregateType}:{e.AggregateId} v{e.AggregateVersion} {e.EventType}@{e.SchemaVersion} attempts={e.AttemptCount} replays={e.ReplayCount} failure={e.LastFailure} at={e.ProcessedAt.UtcDateTime:yyyy-MM-ddTHH:mm:ss.ffffff}+00:00"));
            }
            Console.WriteLine(string.Create(CultureInfo.InvariantCulture, $"dead={dead.Count} (oldest first, at most {OutboxOperations.MaxDeadLetterPage})"));
            return 0;
        case WorkerMode.Replay:
            await OutboxOperations.ReplayDeadAsync(source, command.EventId, command.Reason, CancellationToken.None).ConfigureAwait(false);
            logger.LogWarning("dead outbox event {EventId} returned to the queue by an operator", command.EventId);
            Console.WriteLine($"replayed {command.EventId}");
            return 0;
        case WorkerMode.Skip:
            await OutboxOperations.SkipDeadAsync(source, command.EventId, command.Reason, CancellationToken.None).ConfigureAwait(false);
            logger.LogWarning("dead outbox event {EventId} skipped by an operator", command.EventId);
            Console.WriteLine($"skipped {command.EventId}; subscribers that had not processed it never will");
            return 0;
        case WorkerMode.AdoptRegistry:
            var generation = await worker.AdoptRegistryAsync(CancellationToken.None).ConfigureAwait(false);
            logger.LogWarning("outbox subscriber registry adopted by an operator (generation {Generation})", generation);
            Console.WriteLine(string.Create(CultureInfo.InvariantCulture, $"registry generation {generation} is now in force"));
            return 0;
        default:
            throw new InvalidOperationException("unknown mode");
    }
}
catch (RecoveryRefusedException refused)
{
    await Console.Error.WriteLineAsync(refused.Message).ConfigureAwait(false);
    return 2;
}
catch (Exception error) when (DatabaseErrors.IsDatabaseFailure(error))
{
#pragma warning disable S6667 // Only the SQLSTATE is logged: the exception can carry connection details.
    logger.LogError("outbox database check failed (sqlstate {SqlState})", DatabaseErrors.Postgres(error)?.SqlState);
#pragma warning restore S6667
    await Console.Error.WriteLineAsync("outbox database unavailable; check the local database and migrations").ConfigureAwait(false);
    return 1;
}
#pragma warning restore CA1848
