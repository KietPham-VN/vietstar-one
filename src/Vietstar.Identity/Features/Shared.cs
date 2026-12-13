using Vietstar.Application;
using Vietstar.Database;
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
