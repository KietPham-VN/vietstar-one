using Microsoft.Extensions.DependencyInjection;
using Npgsql;
using Vietstar.Application;
using Vietstar.Database;
using Vietstar.Identity.Domain;
using Vietstar.Identity.Features.CreateRole;
using Vietstar.Identity.Features.ListUsers;
using Vietstar.Identity.Tests.Harness;
using Vietstar.Identity.Views;
using Vietstar.SharedKernel;
using Vietstar.TestSupport;

namespace Vietstar.Identity.Tests;

/// <summary>
/// The authorization statements of a request travel in one round trip (PERF-006) and keep what they guaranteed as
/// separate statements: the order in which a failure is reported, and a revocation that either commits before a
/// command reads its grants or waits for it.
/// </summary>
public sealed class AuthorizationRoundTripTests
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private static async Task<(IdentityHost Host, StatementLog Log)> StartAsync(TimeSpan? lockTimeout = null)
    {
        var log = new StatementLog();
        var host = await IdentityHost.StartAsync(null, null, Ct, builder =>
        {
            // The server's own connection settings, reporting to the statement log.
            var url = Environment.GetEnvironmentVariable("DATABASE_URL")!;
            var options = lockTimeout is { } wait ? new DatabaseOptions { Url = url, LockTimeout = wait } : new DatabaseOptions { Url = url };
            // Registered by factory, so the provider owns and disposes the data source.
            builder.Services.AddSingleton(_ => log.CreateDataSource(options.ConnectionString()));
        });
        return (host, log);
    }

    [Fact]
    public async Task A_permission_query_authorizes_in_one_round_trip()
    {
        var (h, log) = await StartAsync();
        await using var host = h;
        var carol = await h.UserAsync("carol.nguyen", cancellationToken: Ct);
        await h.GrantAsync(carol, Permissions.UsersRead);
        await h.SendAsync<Page<UserView>>(new ListUsers(), carol, Ct);

        log.Clear();
        await h.SendAsync<Page<UserView>>(new ListUsers(), carol, Ct);

        // The principal, the role grants and the direct grants: one batch, in that order.
        var authorization = Assert.Single(log.Statements, static sql => sql.Contains("identity_sessions s", StringComparison.Ordinal));
        var role = authorization.IndexOf("identity_role_assignments a", StringComparison.Ordinal);
        var direct = authorization.IndexOf("identity_permission_grants g", StringComparison.Ordinal);
        Assert.True(role > 0 && direct > role, authorization);
        Assert.Equal(1, log.Count("identity_role_assignments a"));
        Assert.Equal(1, log.Count("identity_permission_grants g"));
        // Read-only snapshot, authorization, the page of users, commit.
        Assert.Equal(4, log.RoundTrips);
    }

    [Fact]
    public async Task An_ended_session_is_reported_before_a_missing_permission()
    {
        var (h, _) = await StartAsync();
        await using var host = h;
        var carol = await h.UserAsync("carol.nguyen", cancellationToken: Ct);
        Assert.Equal(ErrorCode.PermissionDenied, await h.FailureAsync<Page<UserView>>(new ListUsers(), carol, Ct));
        await h.ExecuteAsync("UPDATE identity_sessions SET revoked_at = now(), revoked_reason = 'logout' WHERE id = $1", Ct, carol.SessionId);
        Assert.Equal(ErrorCode.Unauthenticated, await h.FailureAsync<Page<UserView>>(new ListUsers(), carol, Ct));
        // Holding the permission changes nothing for a session that has ended.
        await h.GrantAsync(carol, Permissions.UsersRead);
        Assert.Equal(ErrorCode.Unauthenticated, await h.FailureAsync<Page<UserView>>(new ListUsers(), carol, Ct));
    }

    [Fact]
    public async Task An_administration_command_checks_and_locks_its_actor_in_one_round_trip()
    {
        var (h, log) = await StartAsync();
        await using var host = h;
        await h.SendAsync<RoleView>(new CreateRole("First", "", [Permissions.UsersRead.Code]), h.Admin, Ct);

        log.Clear();
        await h.SendAsync<RoleView>(new CreateRole("Second", "", [Permissions.UsersRead.Code]), h.Admin, Ct);

        var actor = Assert.Single(log.Statements, static sql => sql.Contains("identity_sessions s", StringComparison.Ordinal));
        Assert.Contains("FOR SHARE OF u, s", actor, StringComparison.Ordinal);
        // The three locks come before the read of what they lock.
        var locks = actor.IndexOf("identity_permission_grants WHERE user_id = $1 AND revoked_at IS NULL FOR SHARE", StringComparison.Ordinal);
        var grants = actor.IndexOf("UNION ALL", StringComparison.Ordinal);
        Assert.True(locks > 0 && grants > locks, actor);
        Assert.Equal(1, log.Count("UNION ALL"));
    }

    [Fact]
    public async Task A_revocation_in_flight_is_waited_for_and_then_denies_the_command()
    {
        var (h, _) = await StartAsync();
        await using var host = h;
        var lena = await h.UserAsync("lena.ha", cancellationToken: Ct);
        await h.GrantAsync(lena, Permissions.UsersRead);
        var grant = await h.GrantAsync(lena, Permissions.RolesCreate);
        await h.SendAsync<RoleView>(new CreateRole("Before", "", [Permissions.UsersRead.Code]), lena, Ct);

        await using var connection = new NpgsqlConnection(h.Database.ConnectionString);
        await connection.OpenAsync(Ct);
        await using var revocation = await connection.BeginTransactionAsync(Ct);
        await using (var revoke = new NpgsqlCommand("UPDATE identity_permission_grants SET revoked_at = now() WHERE id = $1", connection, revocation))
        {
            revoke.Parameters.AddWithValue(grant);
            Assert.Equal(1, await revoke.ExecuteNonQueryAsync(Ct));
        }

        // The command's lock statement waits for the revocation; the read after it must see the outcome.
        var command = h.FailureAsync<RoleView>(new CreateRole("During", "", [Permissions.UsersRead.Code]), lena, Ct);
        Assert.NotSame(command, await Task.WhenAny(command, Task.Delay(TimeSpan.FromMilliseconds(750), Ct)));
        await revocation.CommitAsync(Ct);
        Assert.Equal(ErrorCode.PermissionDenied, await command);
        Assert.Equal(0L, await h.ScalarAsync<long>("SELECT count(*) FROM identity_roles WHERE name = 'During'", Ct));
    }

    [Fact]
    public async Task A_revocation_that_rolls_back_lets_the_waiting_command_through()
    {
        var (h, _) = await StartAsync();
        await using var host = h;
        var lena = await h.UserAsync("lena.ha", cancellationToken: Ct);
        await h.GrantAsync(lena, Permissions.UsersRead);
        var grant = await h.GrantAsync(lena, Permissions.RolesCreate);

        await using var connection = new NpgsqlConnection(h.Database.ConnectionString);
        await connection.OpenAsync(Ct);
        await using var revocation = await connection.BeginTransactionAsync(Ct);
        await using (var revoke = new NpgsqlCommand("UPDATE identity_permission_grants SET revoked_at = now() WHERE id = $1", connection, revocation))
        {
            revoke.Parameters.AddWithValue(grant);
            await revoke.ExecuteNonQueryAsync(Ct);
        }

        var command = h.SendAsync<RoleView>(new CreateRole("Kept", "", [Permissions.UsersRead.Code]), lena, Ct);
        Assert.NotSame(command, await Task.WhenAny(command, Task.Delay(TimeSpan.FromMilliseconds(750), Ct)));
        await revocation.RollbackAsync(Ct);
        Assert.Equal("Kept", (await command).Name);
    }

    [Fact]
    public async Task An_ended_session_is_reported_even_when_a_later_lock_of_the_batch_times_out()
    {
        var (h, _) = await StartAsync(TimeSpan.FromMilliseconds(300));
        await using var host = h;
        var lena = await h.UserAsync("lena.ha", cancellationToken: Ct);
        var grant = await h.GrantAsync(lena, Permissions.RolesCreate);
        await h.ExecuteAsync("UPDATE identity_sessions SET revoked_at = now(), revoked_reason = 'logout' WHERE id = $1", Ct, lena.SessionId);

        // Another transaction holds the grant row, so the batch's lock statement fails after the principal
        // statement has already found no session.
        await using var connection = new NpgsqlConnection(h.Database.ConnectionString);
        await connection.OpenAsync(Ct);
        await using var held = await connection.BeginTransactionAsync(Ct);
        await using (var touch = new NpgsqlCommand("UPDATE identity_permission_grants SET expires_at = expires_at WHERE id = $1", connection, held))
        {
            touch.Parameters.AddWithValue(grant);
            Assert.Equal(1, await touch.ExecuteNonQueryAsync(Ct));
        }

        Assert.Equal(ErrorCode.Unauthenticated, await h.FailureAsync<RoleView>(new CreateRole("Never", "", [Permissions.UsersRead.Code]), lena, Ct));
        await held.RollbackAsync(Ct);
    }
}
