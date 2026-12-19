namespace Vietstar.SharedKernel;

/// <summary>Source of the current UTC time. Tests inject a fixed clock.</summary>
public interface IClock
{
    DateTimeOffset UtcNow { get; }
}

public sealed class SystemClock : IClock
{
    public static readonly SystemClock Instance = new();
    public DateTimeOffset UtcNow => DateTimeOffset.UtcNow;
}

public sealed class FixedClock(DateTimeOffset now) : IClock
{
    public DateTimeOffset UtcNow { get; } = now.ToUniversalTime();
}

/// <summary>Who is acting: nobody, a signed-in principal, or a service principal.</summary>
public abstract record Actor
{
    private Actor() { }

    public static readonly Actor Anonymous = new AnonymousActor();

    public static Actor Principal(PrincipalId id) => new PrincipalActor(id);

    public static Actor Service(PrincipalId id) => new ServiceActor(id);

    /// <summary>The acting principal for a signed-in user; null for anonymous and service actors.</summary>
    public virtual PrincipalId? PrincipalIdOrNull => null;

    /// <summary>The audited actor id: a principal or service, null when anonymous.</summary>
    public virtual Guid? AuditActorId => null;

    public sealed record AnonymousActor : Actor;

    public sealed record PrincipalActor(PrincipalId Id) : Actor
    {
        public override PrincipalId? PrincipalIdOrNull => Id;

        public override Guid? AuditActorId => Id.Value;
    }

    public sealed record ServiceActor(PrincipalId Id) : Actor
    {
        public override Guid? AuditActorId => Id.Value;
    }
}

/// <summary>Request-scoped identity and tracing data every command and query receives.</summary>
public sealed record OperationContext(
    RequestId RequestId,
    CorrelationId CorrelationId,
    CausationId? CausationId,
    Actor Actor,
    SessionId? SessionId = null)
{
    public OperationContext WithSession(SessionId sessionId) => this with { SessionId = sessionId };

    /// <summary>A context for operator or background work with no inbound request.</summary>
    public static OperationContext System(Actor actor)
    {
        var request = RequestId.Generate();
        return new OperationContext(request, CorrelationId.Generate(), null, actor);
    }
}
