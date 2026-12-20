using Mediator;
using Vietstar.Application;

namespace Vietstar.Architecture.Tests;

/// <summary>
/// The command pipeline commits the handler's outbox events and receipt in one transaction, but it does not write
/// audit records: every command handler appends its own through <c>AuditLog</c> (audit finding ARC-04). This rule
/// makes that convention fail the build when a handler forgets it. A handler that legitimately writes no audit record
/// is listed in <see cref="Exempt"/> with the reason.
/// </summary>
public sealed class AuditRecordTests
{
    private const string AuditLogType = "Vietstar.Database.Pipeline.AuditLog";

    /// <summary>Command handlers that write no audit record, and why. Keep this list short and justified.</summary>
    private static readonly Dictionary<string, string> Exempt = new(StringComparer.Ordinal)
    {
        // Housekeeping by the maintenance actor: deletes sessions that ended more than a week ago and expired
        // logout-token records. It changes no live state (the legacy-session revocation went with B5), so there is
        // nothing to audit.
        ["Vietstar.Identity.Features.CleanupSessions.CleanupSessionsHandler"] = "maintenance housekeeping of ended records only",
        // Housekeeping by the catalog maintenance actor: deletes website leads whose retention ended. Expired leads
        // are already hidden from every reader, so nothing visible changes; the worker logs how many it deleted.
        ["Vietstar.Catalog.Features.ExpireLeads.ExpireLeadsHandler"] = "maintenance housekeeping of expired leads only",
    };

    private static IEnumerable<Type> CommandHandlers() => Production.Types()
        .Where(t => !t.IsAbstract && !t.IsInterface)
        .Where(t => Production.ClosedInterfaces(t, typeof(ICommandHandler<,>))
            .Any(i => Production.ClosedInterfaces(i.GetGenericArguments()[0], typeof(IAppCommand<>)).Any()));

    private static Type Outermost(Type type)
    {
        while (type.DeclaringType is not null)
        {
            type = type.DeclaringType;
        }
        return type;
    }

    private static HashSet<Type> AuditingTypes() => Production.Assemblies.SelectMany(IlCalls.Of)
        .Where(call => call.Callee.StartsWith(AuditLogType + "::", StringComparison.Ordinal))
        .Select(call => Outermost(call.Caller))
        .ToHashSet();

    [Fact]
    public void Every_command_handler_appends_an_audit_record()
    {
        var auditing = AuditingTypes();
        var handlers = CommandHandlers().ToArray();
        // Not vacuous: both modules' handlers are discovered.
        Assert.True(handlers.Length >= 20, $"only {handlers.Length} command handlers discovered");
        var missing = handlers
            .Where(h => !auditing.Contains(h) && !Exempt.ContainsKey(h.FullName!))
            .Select(h => h.FullName)
            .Order(StringComparer.Ordinal)
            .ToArray();
        Assert.Empty(missing);
    }

    [Fact]
    public void Exemptions_name_existing_handlers_that_really_write_no_audit_record()
    {
        var auditing = AuditingTypes();
        var handlers = CommandHandlers().ToDictionary(h => h.FullName!, StringComparer.Ordinal);
        Assert.All(Exempt, entry =>
        {
            Assert.True(handlers.ContainsKey(entry.Key), $"{entry.Key} is not a command handler");
            Assert.False(auditing.Contains(handlers[entry.Key]), $"{entry.Key} writes audit records: remove its exemption");
            Assert.False(string.IsNullOrWhiteSpace(entry.Value), $"{entry.Key} needs a reason");
        });
    }
}
