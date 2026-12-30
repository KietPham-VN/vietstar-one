using System.Diagnostics;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging.Abstractions;
using Npgsql;
using Vietstar.Identity.Features.CreateUser;
using Vietstar.Identity.Keycloak;
using Vietstar.Identity.Tests.Harness;
using Vietstar.Identity.Views;
using Vietstar.Outbox;

namespace Vietstar.Identity.Tests;

/// <summary>
/// Who repeats a failed request to Keycloak: the client its reads, the outbox the whole delivery. Counted where the
/// requests arrive, so the two budgets never multiply on a write.
/// </summary>
public sealed class KeycloakFailureTests
{
    private static readonly TimeSpan RequestTimeout = TimeSpan.FromSeconds(1.5);

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    [Theory]
    // A read is repeated at once: the delivery succeeds and costs none of the outbox's budget.
    [InlineData("find", new[] { Fault.Unavailable, Fault.Reset }, 3, 1, 1, 1)]
    // A write is sent once in a delivery, whether Keycloak refused it, dropped it or carried it out unheard.
    [InlineData("create", new[] { Fault.Unavailable }, 2, 2, 1, 2)]
    [InlineData("create", new[] { Fault.Reset }, 2, 2, 1, 2)]
    [InlineData("create", new[] { Fault.CommitThenHang }, 2, 1, 1, 2)]
    // The mail that went out unheard is sent again by the next delivery, and only by that.
    [InlineData("email", new[] { Fault.CommitThenHang }, 2, 1, 2, 2)]
    public async Task Provisioning_repeats_reads_in_the_client_and_writes_through_the_outbox(
        string failing, Fault[] faults, int finds, int creates, int emails, int deliveries)
    {
        await using var h = await IdentityHost.StartAsync(Ct);
        await using var keycloak = await FailingKeycloak.StartAsync(Ct);
        await using var client = Client(keycloak);
        await using var source = NpgsqlDataSource.Create(h.Database.ConnectionString);
        var worker = new OutboxWorker(
            source, client.GetServices<IOutboxConsumer>(),
            new OutboxWorkerOptions { RetryBase = TimeSpan.FromMilliseconds(10), RetryCap = TimeSpan.FromMilliseconds(20) }, NullLogger<OutboxWorker>.Instance);
        await DeliverOneAsync(worker); // The host's own administrator.
        keycloak.Forget();

        var user = await h.SendAsync<UserView>(new CreateUser("tuan.vo", "tuan.vo@example.vn", "Tuấn Võ"), h.Admin, Ct);
        keycloak.Fail(failing, faults);
        await DeliverOneAsync(worker);

        Assert.Equal((finds, creates, emails), (keycloak.Count("find"), keycloak.Count("create"), keycloak.Count("email")));
        Assert.Equal(deliveries, await h.ScalarAsync<int>("SELECT attempt_count FROM outbox_events WHERE aggregate_id = $1", Ct, user.Id));
        Assert.Equal(2, keycloak.Users);
    }

    [Fact]
    public async Task A_read_gives_up_after_two_repeats_and_keeps_the_clients_timeout()
    {
        await using var keycloak = await FailingKeycloak.StartAsync(Ct);
        await using var client = Client(keycloak);
        var admin = client.GetRequiredService<KeycloakAdminClient>();

        // One page of the operator's reconciliation, and the token before it, survive a restarting Keycloak.
        keycloak.Fail("token", Fault.Unavailable);
        keycloak.Fail("find", Fault.Unavailable, Fault.Reset);
        Assert.Empty(await admin.ListAsync(0, 10, Ct));
        Assert.Equal((2, 3), (keycloak.Count("token"), keycloak.Count("find")));

        keycloak.Forget();
        keycloak.Fail("find", Fault.Unavailable, Fault.Unavailable, Fault.Unavailable);
        Assert.True((await Assert.ThrowsAsync<KeycloakException>(() => admin.ListAsync(0, 10, Ct))).Retryable);
        Assert.Equal(3, keycloak.Count("find"));

        keycloak.Forget();
        keycloak.Fail("find", Fault.CommitThenHang);
        var started = Stopwatch.GetTimestamp();
        Assert.True((await Assert.ThrowsAsync<KeycloakException>(() => admin.ListAsync(0, 10, Ct))).Retryable);
        Assert.Equal(1, keycloak.Count("find"));
        Assert.InRange(Stopwatch.GetElapsedTime(started), RequestTimeout - TimeSpan.FromMilliseconds(100), 2 * RequestTimeout);
    }

    private static ServiceProvider Client(FailingKeycloak keycloak)
    {
        var services = new ServiceCollection();
        services.AddLogging();
        services.AddIdentityProvisioning(new KeycloakProvisioningOptions
        {
            Authority = new Uri(keycloak.Authority),
            ClientSecret = "synthetic",
            RequestTimeout = RequestTimeout,
        });
        return services.BuildServiceProvider();
    }

    private static async Task DeliverOneAsync(OutboxWorker worker)
    {
        for (var run = 0; run < 200; run++)
        {
            if ((await worker.RunOnceAsync(Ct)).Completed > 0)
            {
                return;
            }
            await Task.Delay(10, Ct);
        }
        Assert.Fail("the event was not delivered");
    }
}
