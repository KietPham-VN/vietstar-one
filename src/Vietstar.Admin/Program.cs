using Vietstar.Admin;
using Vietstar.Database;
using Vietstar.Migrations;

try
{
    var options = AdminOptions.Parse(args);
    var database = new DatabaseOptions
    {
        Url = Settings.Required("DATABASE_URL"),
        MaxPoolSize = 2,
        ApplicationName = "vietstar-admin",
        // Migrations may rewrite large tables: no statement limit, but never wait forever for a lock.
        StatementTimeout = TimeSpan.Zero,
        LockTimeout = TimeSpan.FromMinutes(1),
    };
    var connectionString = database.ConnectionString();
    switch (options.Command)
    {
        case "migrate":
            var before = await SchemaMigrator.StatusAsync(connectionString).ConfigureAwait(false);
            var after = await SchemaMigrator.MigrateAsync(connectionString).ConfigureAwait(false);
            Console.WriteLine($"migrations: {before.Pending.Count} applied now, {after.Applied.Count} in total, none pending");
            return 0;
        case "migrate-status":
            var status = await SchemaMigrator.StatusAsync(connectionString).ConfigureAwait(false);
            Console.WriteLine(status.Describe());
            if (!status.Compatible)
            {
                await Console.Error.WriteLineAsync("the database does not match this release's migrations").ConfigureAwait(false);
                return 1;
            }
            return 0;
        case "migrate-plan":
            // JSON for the blue-green deploy: pending migrations and every known one with its expand/contract phase.
            var plan = await SchemaMigrator.StatusAsync(connectionString).ConfigureAwait(false);
            Console.WriteLine(SchemaPlan.Json(plan, SchemaCompatibility.Classify()));
            return plan.Compatible ? 0 : 1;
        default:
            // Identity commands run through the command pipeline with the server's statement limits.
            return await AdminIdentityCommands.RunAsync(options, database with { StatementTimeout = TimeSpan.FromSeconds(30), LockTimeout = TimeSpan.FromSeconds(10) })
                .ConfigureAwait(false);
    }
}
catch (ArgumentException invalid)
{
    await Console.Error.WriteLineAsync(invalid.Message).ConfigureAwait(false);
    return 2;
}
catch (Vietstar.SharedKernel.VietstarException failed)
{
    await Console.Error.WriteLineAsync($"refused ({failed.Code}): {failed.Message}").ConfigureAwait(false);
    return 1;
}
catch (Vietstar.Identity.Keycloak.KeycloakException unavailable)
{
    await Console.Error.WriteLineAsync($"keycloak call failed ({(unavailable.Status is { } status ? (int)status : 0)}): {unavailable.Message}").ConfigureAwait(false);
    return 1;
}
catch (InvalidOperationException refused)
{
    await Console.Error.WriteLineAsync(refused.Message).ConfigureAwait(false);
    return 1;
}
catch (Exception error) when (DatabaseErrors.IsDatabaseFailure(error))
{
    await Console.Error.WriteLineAsync($"database failure (sqlstate {DatabaseErrors.Postgres(error)?.SqlState ?? "none"}); check DATABASE_URL and the database").ConfigureAwait(false);
    return 1;
}
