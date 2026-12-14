using Vietstar.Application;

namespace Vietstar.Database.Pipeline;

internal static class Authorizers
{
    /// <summary>Exactly one authorizer per request type, or the request is refused (fail-closed).</summary>
    public static IRequestAuthorizer<TRequest> Single<TRequest>(IEnumerable<IRequestAuthorizer<TRequest>> authorizers)
    {
        using var enumerator = authorizers.GetEnumerator();
        if (!enumerator.MoveNext())
        {
            throw new InvalidOperationException($"{typeof(TRequest).Name} has no IRequestAuthorizer; every command and query needs exactly one.");
        }
        var single = enumerator.Current;
        return enumerator.MoveNext()
            ? throw new InvalidOperationException($"{typeof(TRequest).Name} has more than one IRequestAuthorizer.")
            : single;
    }
}
