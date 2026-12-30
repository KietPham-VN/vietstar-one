using Vietstar.Identity.Features.Logout;
using Vietstar.Identity.Features.SetUserEnabled;
using Vietstar.Identity.Features.UpdateUser;
using Vietstar.Identity.Sessions;
using Vietstar.Identity.Tests.Harness;
using Vietstar.Identity.Views;
using Vietstar.TestSupport;

namespace Vietstar.Identity.Tests;

/// <summary>What the module leaves in the outbox: an event written before a deployment is delivered by the worker after it.</summary>
public sealed class StoredEventTests
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    [Fact]
    public async Task Every_identity_event_keeps_its_stored_format()
    {
        await using var h = await IdentityHost.StartAsync(Ct);
        var user = await h.UserAsync("tuan.vo", cancellationToken: Ct);
        var view = await h.ViewAsync(user.Id);
        view = await h.SendAsync<UserView>(new UpdateUser(user.Id, view.Version, "tuan.vo2@example.vn", "Tuấn Võ"), h.Admin, Ct);
        view = await h.SendAsync<UserView>(new SetUserEnabled(user.Id, view.Version, false), h.Admin, Ct);
        await h.SendAsync<UserView>(new SetUserEnabled(user.Id, view.Version, true), h.Admin, Ct);
        // Active, with a session bound to the identity provider's, as a completed sign-in leaves the account.
        await h.ExecuteAsync("UPDATE identity_users SET status = 'active' WHERE id = $1", Ct, user.Id);
        var session = await h.SignInAsync(user.Id, user.Username, Ct);
        await h.ExecuteAsync(
            """
            INSERT INTO identity_oidc_sessions (session_id, issuer, subject, idp_session_id, protected_tokens, access_expires_at, refreshed_at)
            VALUES ($1, 'https://id.example.vn/auth/realms/vietstar', 'subject', 'idp-session', 'unused', now() + INTERVAL '5 minutes', now())
            """, Ct, session.SessionId);
        await h.SendAsync<long>(new Logout(false), session, Ct);

        var events = await StoredEvents.ReadAsync(h.Database.ConnectionString, user.Id, Ct);
        Assert.All(IdentityEvents.All, type => Assert.Contains($" {type} ", events, StringComparison.Ordinal));
        Snapshot.Matches("identity-events", events);
        // Identifiers only: the subscribers read the account from the database.
        Assert.DoesNotContain("tuan.vo", events, StringComparison.Ordinal);
        Assert.DoesNotContain("Tuấn", events, StringComparison.Ordinal);
    }
}
