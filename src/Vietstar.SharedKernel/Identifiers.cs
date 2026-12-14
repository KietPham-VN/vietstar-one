namespace Vietstar.SharedKernel;

/// <summary>UUIDv7 helpers: every identifier the application generates is a version 7, RFC 9562 UUID.</summary>
public static class UuidV7
{
    public static Guid New() => Guid.CreateVersion7();

    /// <summary>True when <paramref name="value"/> is an RFC 9562 variant, version 7 UUID.</summary>
    public static bool IsValid(Guid value)
    {
        if (value == Guid.Empty || value.Version != 7)
        {
            return false;
        }
        // Variant bits 10xx live in the high bits of byte 8 of the big-endian layout.
        Span<byte> bytes = stackalloc byte[16];
        value.TryWriteBytes(bytes, bigEndian: true, out _);
        return (bytes[8] & 0xC0) == 0x80;
    }

    public static Guid Require(Guid value) =>
        IsValid(value) ? value : throw new DomainException(DomainErrorKind.InvalidIdentifier);
}

/// <summary>Identifies one aggregate instance.</summary>
public readonly record struct AggregateId(Guid Value)
{
    public static AggregateId Generate() => new(UuidV7.New());
    public static AggregateId From(Guid value) => new(UuidV7.Require(value));
    public override string ToString() => Value.ToString();
}

/// <summary>Identifies one inbound request.</summary>
public readonly record struct RequestId(Guid Value)
{
    public static RequestId Generate() => new(UuidV7.New());
    public static RequestId From(Guid value) => new(UuidV7.Require(value));
    public override string ToString() => Value.ToString();
}

/// <summary>Correlates every request and event of one business flow.</summary>
public readonly record struct CorrelationId(Guid Value)
{
    public static CorrelationId Generate() => new(UuidV7.New());
    public static CorrelationId From(Guid value) => new(UuidV7.Require(value));
    public override string ToString() => Value.ToString();
}

/// <summary>Identifies one outbox event.</summary>
public readonly record struct EventId(Guid Value)
{
    public static EventId Generate() => new(UuidV7.New());
    public static EventId From(Guid value) => new(UuidV7.Require(value));
    public override string ToString() => Value.ToString();
}

/// <summary>The request or event that caused another event.</summary>
public readonly record struct CausationId(Guid Value)
{
    public static CausationId From(Guid value) => new(UuidV7.Require(value));
    public static CausationId From(RequestId value) => new(value.Value);
    public static CausationId From(EventId value) => new(value.Value);
    public override string ToString() => Value.ToString();
}

/// <summary>Identifies an authenticated principal (a business user or a service).</summary>
public readonly record struct PrincipalId(Guid Value)
{
    public static PrincipalId Generate() => new(UuidV7.New());
    public static PrincipalId From(Guid value) => new(UuidV7.Require(value));
    public override string ToString() => Value.ToString();
}

/// <summary>Identifies an application session.</summary>
public readonly record struct SessionId(Guid Value)
{
    public static SessionId Generate() => new(UuidV7.New());
    public static SessionId From(Guid value) => new(UuidV7.Require(value));
    public override string ToString() => Value.ToString();
}
