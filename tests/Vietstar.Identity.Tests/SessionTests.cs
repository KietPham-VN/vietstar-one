using System.Net;
using Microsoft.Extensions.DependencyInjection;
using Vietstar.Identity.Features.ListOwnSessions;
using Vietstar.Identity.Features.Logout;
using Vietstar.Identity.Features.RevokeOwnSession;
using Vietstar.Identity.Features.RevokeUserSessions;
using Vietstar.Identity.Sessions;
using Vietstar.Identity.Tests.Harness;
using Vietstar.SharedKernel;

namespace Vietstar.Identity.Tests;

/// <summary>Application sessions: idle and absolute expiry, touch, listing and immediate revocation (cf. legacy sessions.rs).</summary>
public sealed class SessionTests
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;
    private static readonly ClientInfo Client = new("tests", IPAddress.Loopback);

    [Fact]
    public async Task Sessions_expire_touch_and_revoke_immediately()
    {
        await using var h = await IdentityHost.StartAsync(Ct);
        var sessions = h.Services.GetRequiredService<ISessionAuthenticator>();
        var carol = await h.UserAsync("carol.nguyen", cancellationToken: Ct);
        Assert.NotNull(await sessions.AuthenticateAsync(carol.Token, Client, Ct));
        // Only browser sessions are accepted: a native session left by the retired Rust release never is.
        await h.ExecuteAsync("UPDATE identity_sessions SET kind = 'native' WHERE id = $1", Ct, carol.SessionId);
        Assert.Null(await sessions.AuthenticateAsync(carol.Token, Client, Ct));
        await h.ExecuteAsync("UPDATE identity_sessions SET kind = 'browser' WHERE id = $1", Ct, carol.SessionId);
        // The token works only by its digest.
        Assert.Null(await sessions.AuthenticateAsync(SecretToken.Generate(), Client, Ct));
        Assert.Equal(0L, await h.ScalarAsync<long>("SELECT count(*) FROM identity_sessions WHERE token_hash = convert_to($1, 'UTF8')", Ct, carol.Token.Value));

        // Activity restarts the idle window (at most once per touch interval), never beyond the absolute deadline.
        await h.ExecuteAsync("UPDATE identity_sessions SET last_seen_at = now() - interval '10 minutes', idle_expires_at = now() + interval '20 minutes' WHERE id = $1", Ct, carol.SessionId);
        var touched = await sessions.AuthenticateAsync(carol.Token, Client, Ct);
        Assert.InRange(touched!.IdleExpiresAt - DateTimeOffset.UtcNow, TimeSpan.FromMinutes(29), TimeSpan.FromMinutes(31));
        await h.ExecuteAsync("UPDATE identity_sessions SET last_seen_at = now() - interval '10 minutes', idle_expires_at = now() + interval '4 minutes', absolute_expires_at = now() + interval '5 minutes' WHERE id = $1", Ct, carol.SessionId);
        touched = await sessions.AuthenticateAsync(carol.Token, Client, Ct);
        Assert.True(touched!.IdleExpiresAt <= touched.AbsoluteExpiresAt);

        // Idle and absolute expiry.
        await h.ExecuteAsync("UPDATE identity_sessions SET idle_expires_at = now() - interval '1 second' WHERE id = $1", Ct, carol.SessionId);
        Assert.Null(await sessions.AuthenticateAsync(carol.Token, Client, Ct));
        var second = await h.SignInAsync(carol.Id, carol.Username, Ct);
        await h.ExecuteAsync("UPDATE identity_sessions SET created_at = now() - interval '13 hours', last_seen_at = now() - interval '2 minutes', idle_expires_at = now() - interval '2 seconds', absolute_expires_at = now() - interval '1 second' WHERE id = $1", Ct, second.SessionId);
        Assert.Null(await sessions.AuthenticateAsync(second.Token, Client, Ct));

        // Listing and revoking one's own sessions; revocation applies to the next request.
        var a = await h.SignInAsync(carol.Id, carol.Username, Ct);
        var b = await h.SignInAsync(carol.Id, carol.Username, Ct);
        var own = await h.SendAsync<OwnSessions>(new ListOwnSessions(), a, Ct);
        Assert.Equal(a.SessionId, own.CurrentSessionId);
        Assert.Equal(2, own.Sessions.Count);
        await h.SendAsync<Mediator.Unit>(new RevokeOwnSession(b.SessionId), a, Ct);
        Assert.Null(await sessions.AuthenticateAsync(b.Token, Client, Ct));
        var someoneElse = await h.UserAsync("dave.pham", cancellationToken: Ct);
        Assert.Equal(ErrorCode.NotFound, await h.FailureAsync<Mediator.Unit>(new RevokeOwnSession(someoneElse.SessionId), a, Ct));

        // An administrator revokes every session of a user; logout ends one's own.
        // Every unrevoked row is closed, the two that already expired included (as in the legacy revoke_all).
        Assert.Equal(3L, await h.SendAsync<long>(new RevokeUserSessions(carol.Id), h.Admin, Ct));
        Assert.Null(await sessions.AuthenticateAsync(a.Token, Client, Ct));
        Assert.Equal("revoked_by_admin", await h.ScalarAsync<string>("SELECT revoked_reason FROM identity_sessions WHERE id = $1", Ct, a.SessionId));
        var c = await h.SignInAsync(carol.Id, carol.Username, Ct);
        Assert.Equal(1L, await h.SendAsync<long>(new Logout(false), c, Ct));
        Assert.Null(await sessions.AuthenticateAsync(c.Token, Client, Ct));
        Assert.Equal(ErrorCode.Unauthenticated, await h.FailureAsync<OwnSessions>(new ListOwnSessions(), c, Ct));
    }

    [Fact]
    public async Task Session_lifetimes_come_from_the_settings()
    {
        await using var h = await IdentityHost.StartAsync(null,
            new Dictionary<string, string> { ["VIETSTAR_SESSION_IDLE_MINUTES"] = "5", ["VIETSTAR_SESSION_ABSOLUTE_HOURS"] = "1" }, Ct);
        var options = h.Services.GetRequiredService<SessionOptions>();
        Assert.Equal(TimeSpan.FromMinutes(5), options.IdleTimeout);
        Assert.Equal(TimeSpan.FromHours(1), options.AbsoluteTimeout);
    }
}
