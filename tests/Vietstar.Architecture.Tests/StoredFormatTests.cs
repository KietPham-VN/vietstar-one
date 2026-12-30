using System.Reflection;
using System.Text;
using Vietstar.Application;
using Vietstar.Database.Pipeline;
using Vietstar.TestSupport;

namespace Vietstar.Architecture.Tests;

/// <summary>
/// Snapshots of what the command pipeline keeps in live databases for every idempotent command. A retry after a
/// deployment is compared with the stored fingerprint and answered from the stored response, so both must stay
/// readable. A difference here is a change of a stored format: ship a reader for the old one or a migration, then
/// approve the new text (<see cref="Snapshot"/>) in the same pull request.
/// </summary>
public sealed class StoredFormatTests
{
    private static readonly (string Name, Type Type, Type Response)[] Commands =
    [
        .. Production.Types()
            .Where(static t => !t.IsAbstract && !t.IsInterface && typeof(IIdempotentCommand).IsAssignableFrom(t))
            .Select(static t => (Type: t, Contract: Production.ClosedInterfaces(t, typeof(IAppCommand<>)).Single()))
            .Select(static c => (RequestRulesTests.CommandName(c.Type), c.Type, c.Contract.GetGenericArguments()[0]))
            .OrderBy(static c => c.Item1, StringComparer.Ordinal),
    ];

    [Fact]
    public void Request_fingerprints() => Snapshot.Matches("command-requests", Lines(static c =>
        Encoding.UTF8.GetString(((IIdempotentCommand)Sample.Of(c.Type)).CanonicalRequest())));

    [Fact]
    public void Receipts() => Snapshot.Matches("command-receipts", Lines(static c => Encode(c.Response, Sample.Of(c.Response))));

    [Fact]
    public void Receipts_are_read_back_as_they_were_written()
    {
        Assert.All(Commands.Select(static c => c.Response).Distinct(), static response =>
        {
            var stored = Encode(response, Sample.Of(response));
            var read = Generic(nameof(ReceiptJson.Decode), response).Invoke(null, [stored])!;
            Assert.Equal(stored, Encode(response, read));
        });
    }

    private static string Lines(Func<(string Name, Type Type, Type Response), string> format)
    {
        // Not vacuous: the three modules' commands are discovered.
        Assert.True(Commands.Length >= 40, $"only {Commands.Length} idempotent commands discovered");
        return string.Join('\n', Commands.Select(c => $"{c.Name}\n  {format(c)}"));
    }

    private static string Encode(Type response, object value) => (string)Generic(nameof(ReceiptJson.Encode), response).Invoke(null, [value])!;

    private static MethodInfo Generic(string method, Type response) => typeof(ReceiptJson).GetMethod(method)!.MakeGenericMethod(response);
}
