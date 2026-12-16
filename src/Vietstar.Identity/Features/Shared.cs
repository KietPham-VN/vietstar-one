using Microsoft.EntityFrameworkCore;
using Vietstar.Application;
using Vietstar.Database;
using Vietstar.Database.Persistence;
using Vietstar.Identity.Persistence;
using Vietstar.Identity.Views;
using Vietstar.SharedKernel;

namespace Vietstar.Identity.Features;

/// <summary>Confirms that a non-global scope names a real branch, warehouse or resource (legacy <c>ScopeRegistry</c>).</summary>
public interface IScopeRegistry
{
    Task<bool> ContainsAsync(DatabaseSession session, AccessScope scope, CancellationToken cancellationToken);
}

/// <summary>No branch, warehouse or resource registry exists yet: only the global scope is accepted.</summary>
public sealed class GlobalScopeOnly : IScopeRegistry
{
    public Task<bool> ContainsAsync(DatabaseSession session, AccessScope scope, CancellationToken cancellationToken) =>
        Task.FromResult(scope is AccessScope.GlobalScope);
}

/// <summary>Input rules shared by the identity validators (legacy <c>admin/mod.rs</c>).</summary>
internal static class Rules
{
    public const int MaxGrantLifetimeDays = 5 * 366;

    /// <summary>An expiry must lie in the future and at most five years ahead.</summary>
    public static bool ValidExpiry(DateTimeOffset? expiresAt, IClock clock)
    {
        var now = clock.UtcNow;
        return expiresAt is not { } at || (at > now && at <= now.AddDays(MaxGrantLifetimeDays));
    }

    /// <summary>Unique violations become CONFLICT; everything else propagates.</summary>
    public static async Task<TResult> ConflictOnUniqueAsync<TResult>(Func<Task<TResult>> action)
    {
        try
        {
            return await action().ConfigureAwait(false);
        }
        catch (Exception error) when (DatabaseErrors.IsUniqueViolation(error))
        {
            throw new VietstarException(ErrorCode.Conflict);
        }
    }
}

/// <summary>Account rows changed by several slices.</summary>
internal static class Accounts
{
    /// <summary>
    /// Locks the account (<c>FOR UPDATE</c>, held until commit) and checks the caller's expected version: NOT_FOUND,
    /// then ABORTED. Returns the status and email address read under the lock.
    /// </summary>
    public static async Task<(string Status, string Email)> LockAsync(
        DatabaseSession session, Guid user, long expectedVersion, CancellationToken cancellationToken)
    {
        await using var current = session.Sql("SELECT status, email, version FROM identity_users WHERE id = $1 FOR UPDATE").With(user);
        await using var reader = await current.ExecuteReaderAsync(cancellationToken).ConfigureAwait(false);
        if (!await reader.ReadAsync(cancellationToken).ConfigureAwait(false))
        {
            throw new VietstarException(ErrorCode.NotFound);
        }
        if (reader.GetInt64(2) != expectedVersion)
        {
            throw new VietstarException(ErrorCode.ConcurrencyConflict);
        }
        return (reader.GetString(0), reader.GetString(1));
    }

    /// <summary>Sets the account's status and advances its version, stamped with the database clock.</summary>
    public static Task<int> SetStatusAsync(DatabaseSession session, Guid user, string status, CancellationToken cancellationToken) =>
        session.Db<IdentityDbContext>().Set<UserRow>()
            .Where(u => u.Id == user)
            .ExecuteUpdateAsync(set => set
                .SetProperty(u => u.Status, status)
                .SetProperty(u => u.Version, u => u.Version + 1)
                .SetProperty(u => u.UpdatedAt, _ => PostgresFunctions.ClockTimestamp()), cancellationToken);
}
