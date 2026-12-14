using System.Text.Json.Nodes;
using Vietstar.SharedKernel;

namespace Vietstar.Application;

/// <summary>An event a handler recorded; the pipeline writes it to the outbox in the same transaction.</summary>
public sealed record PendingEvent(EventMetadata Metadata, JsonObject Payload);

/// <summary>
/// Events recorded during one command. Scoped per command by the pipeline: events of a failed handler
/// are discarded with its transaction.
/// </summary>
public sealed class PendingEvents
{
    private readonly List<PendingEvent> _events = [];

    public IReadOnlyList<PendingEvent> Items => _events;

    public void Record(EventMetadata metadata, JsonObject payload)
    {
        ArgumentNullException.ThrowIfNull(metadata);
        ArgumentNullException.ThrowIfNull(payload);
        metadata.Validate();
        _events.Add(new PendingEvent(metadata, payload));
    }
}
