namespace Vietstar.Outbox;

/// <summary>The shared registry's form of a set of subscriptions: routes sorted by (consumer, event type, version).</summary>
public sealed record Registry(IReadOnlyList<string> Consumers, IReadOnlyList<string> EventTypes, IReadOnlyList<int> SchemaVersions);

/// <summary>A worker's subscriptions in delivery order, plus the same routes sorted as the shared registry stores them.</summary>
internal sealed class Routes
{
    private Routes(string[] consumers, string[] eventTypes, int[] schemaVersions)
    {
        Consumers = consumers;
        EventTypes = eventTypes;
        SchemaVersions = schemaVersions;
        var sorted = consumers.Select((c, i) => (Consumer: c, Event: eventTypes[i], Version: schemaVersions[i]))
            .OrderBy(r => r.Consumer, StringComparer.Ordinal).ThenBy(r => r.Event, StringComparer.Ordinal).ThenBy(r => r.Version)
            .ToArray();
        Registry = new Registry(
            sorted.Select(r => r.Consumer).ToArray(),
            sorted.Select(r => r.Event).ToArray(),
            sorted.Select(r => r.Version).ToArray());
    }

    public string[] Consumers { get; }
    public string[] EventTypes { get; }
    public int[] SchemaVersions { get; }
    public Registry Registry { get; }

    public static Routes From(IEnumerable<OutboxSubscription> subscriptions)
    {
        var identities = new HashSet<(string, string, int)>();
        var consumers = new List<string>();
        var events = new List<string>();
        var versions = new List<int>();
        foreach (var s in subscriptions)
        {
            if (s.SchemaVersion is < 1 or > 65535 || !ValidLabel(s.Consumer) || !ValidLabel(s.EventType))
            {
                throw new InvalidOperationException(
                    "subscription names and event types must be trimmed, nonempty and at most 200 characters, with schema versions in 1..=65535");
            }
            if (!identities.Add((s.Consumer, s.EventType, s.SchemaVersion)))
            {
                throw new InvalidOperationException("duplicate consumer registration for one event type and schema version");
            }
            consumers.Add(s.Consumer);
            events.Add(s.EventType);
            versions.Add(s.SchemaVersion);
        }
        return new Routes([.. consumers], [.. events], [.. versions]);
    }

    private static bool ValidLabel(string label) =>
        label.Length > 0 && string.Equals(label.Trim(), label, StringComparison.Ordinal)
        && label.EnumerateRunes().Count() <= 200;
}
