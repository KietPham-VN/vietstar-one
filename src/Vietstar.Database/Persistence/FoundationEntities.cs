namespace Vietstar.Database.Persistence;

/// <summary>Row of <c>audit_records</c>. Written by <see cref="Pipeline.AuditLog"/>, read by audit queries.</summary>
public sealed class AuditRecordRow
{
    public Guid Id { get; set; }
    public Guid RequestId { get; set; }
    public Guid CorrelationId { get; set; }
    public Guid? CausationId { get; set; }
    public Guid? ActorId { get; set; }
    public string Action { get; set; } = string.Empty;
    public string ResourceType { get; set; } = string.Empty;
    public Guid ResourceId { get; set; }
    public DateTimeOffset OccurredAt { get; set; }

    /// <summary>The branch the action belongs to (ADR 0015); null for company-wide work and earlier records.</summary>
    public Guid? BranchId { get; set; }

    /// <summary><c>succeeded</c>, or <c>denied</c> for a recorded refusal (ADR 0015, point 6).</summary>
    public string Outcome { get; set; } = "succeeded";

    /// <summary>A code from the action's closed list of reasons.</summary>
    public string? ReasonCode { get; set; }

    /// <summary>A short note entered by the actor where the reason codes cannot cover the case.</summary>
    public string? Note { get; set; }

    /// <summary>Typed business values of the action, such as values before and after (JSON).</summary>
    public string? Detail { get; set; }
}

/// <summary>Row of <c>command_idempotency</c>. Accessed through <see cref="Pipeline.ReceiptStore"/> only.</summary>
public sealed class CommandReceiptRow
{
    public Guid CallerId { get; set; }
    public string Command { get; set; } = string.Empty;
    public byte[] KeyHash { get; set; } = [];
    public byte[] Fingerprint { get; set; } = [];
    public string Response { get; set; } = "{}";
    public DateTimeOffset CompletedAt { get; set; }
    public DateTimeOffset ExpiresAt { get; set; }
}

/// <summary>Row of <c>outbox_events</c>. Written by the pipeline, moved by the outbox worker with explicit SQL.</summary>
public sealed class OutboxEventRow
{
    public Guid EventId { get; set; }
    public Guid AggregateId { get; set; }
    public string AggregateType { get; set; } = string.Empty;
    public long AggregateVersion { get; set; }
    public string EventType { get; set; } = string.Empty;
    public int SchemaVersion { get; set; }
    public string Payload { get; set; } = "{}";
    public Guid CorrelationId { get; set; }
    public Guid? CausationId { get; set; }
    public DateTimeOffset CreatedAt { get; set; }
    public string State { get; set; } = "pending";
    public int AttemptCount { get; set; }
    public DateTimeOffset NextAttemptAt { get; set; }
    public Guid? LeaseOwner { get; set; }
    public Guid? LeaseToken { get; set; }
    public DateTimeOffset? LeaseExpiresAt { get; set; }
    public DateTimeOffset? ProcessedAt { get; set; }
    public string? LastFailure { get; set; }
    public int ReplayCount { get; set; }
    public string? RecoveryReason { get; set; }
}

/// <summary>Row of <c>consumer_inbox</c>: one subscriber's delivery receipt for one event.</summary>
public sealed class ConsumerInboxRow
{
    public string ConsumerName { get; set; } = string.Empty;
    public Guid EventId { get; set; }
    public DateTimeOffset ProcessedAt { get; set; }
}

/// <summary>The singleton <c>outbox_registry</c> row: the subscriptions every worker must agree on.</summary>
public sealed class OutboxRegistryRow
{
    public bool Singleton { get; set; } = true;
    public long Generation { get; set; }
    public string[] Consumers { get; set; } = [];
    public string[] EventTypes { get; set; } = [];
    public int[] SchemaVersions { get; set; } = [];
    public DateTimeOffset UpdatedAt { get; set; }
}
