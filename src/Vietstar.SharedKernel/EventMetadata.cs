namespace Vietstar.SharedKernel;

/// <summary>Which aggregate an event belongs to, at which committed version.</summary>
public sealed record AggregateRef(AggregateId Id, string AggregateType, AggregateVersion Version);

/// <summary>Metadata of one domain event, as written to <c>outbox_events</c>.</summary>
public sealed record EventMetadata
{
    public required EventId EventId { get; init; }
    public required AggregateId AggregateId { get; init; }
    public required string AggregateType { get; init; }
    public required AggregateVersion AggregateVersion { get; init; }
    public required string EventType { get; init; }
    public required ushort SchemaVersion { get; init; }
    public required CorrelationId CorrelationId { get; init; }
    public required CausationId? CausationId { get; init; }
    public required DateTimeOffset CreatedAt { get; init; }

    /// <summary>
    /// Creates metadata for an event of <paramref name="aggregate"/>. The causation defaults to the
    /// request that triggered the command, as in the legacy pipeline.
    /// </summary>
    public static EventMetadata Create(
        AggregateRef aggregate, string eventType, ushort schemaVersion, OperationContext context, IClock clock)
    {
        var metadata = new EventMetadata
        {
            EventId = EventId.Generate(),
            AggregateId = aggregate.Id,
            AggregateType = aggregate.AggregateType,
            AggregateVersion = aggregate.Version,
            EventType = eventType,
            SchemaVersion = schemaVersion,
            CorrelationId = context.CorrelationId,
            CausationId = context.CausationId ?? Vietstar.SharedKernel.CausationId.From(context.RequestId),
            CreatedAt = clock.UtcNow,
        };
        metadata.Validate();
        return metadata;
    }

    public void Validate()
    {
        if (!IsValidName(AggregateType) || !IsValidName(EventType))
        {
            throw new DomainException(DomainErrorKind.InvalidEventName);
        }
        if (SchemaVersion == 0)
        {
            throw new DomainException(DomainErrorKind.InvalidEventName);
        }
        if (AggregateVersion == AggregateVersion.Initial)
        {
            throw new DomainException(DomainErrorKind.UncommittedAggregateVersion);
        }
    }

    /// <summary>1 to 128 characters of ASCII letters, digits, '.', '_' and '-'.</summary>
    public static bool IsValidName(string name) =>
        name.Length is >= 1 and <= 128
        && name.All(static c => c is (>= 'a' and <= 'z') or (>= 'A' and <= 'Z') or (>= '0' and <= '9') or '.' or '_' or '-');
}
